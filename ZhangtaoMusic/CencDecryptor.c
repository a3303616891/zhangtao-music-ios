#include "CencDecryptor.h"

#include <CommonCrypto/CommonCryptor.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

typedef struct {
    size_t start;
    size_t size;
    size_t data_start;
    char type[5];
} ZTBox;

static void set_err(char *buf, size_t n, const char *msg) {
    if (buf && n > 0) {
        snprintf(buf, n, "%s", msg ? msg : "音频解密失败");
    }
}

static uint16_t rd16(const uint8_t *d, size_t o) {
    return (uint16_t)(((uint16_t)d[o] << 8) | (uint16_t)d[o + 1]);
}

static uint32_t rd32(const uint8_t *d, size_t o) {
    return ((uint32_t)d[o] << 24) | ((uint32_t)d[o + 1] << 16) |
           ((uint32_t)d[o + 2] << 8) | (uint32_t)d[o + 3];
}

static uint64_t rd64(const uint8_t *d, size_t o) {
    uint64_t hi = (uint64_t)rd32(d, o);
    uint64_t lo = (uint64_t)rd32(d, o + 4);
    return (hi << 32) | lo;
}

static int read_box(const uint8_t *d, size_t pos, size_t end, ZTBox *b) {
    if (pos + 8 > end) return 0;
    uint64_t size = (uint64_t)rd32(d, pos);
    size_t header = 8;
    if (size == 1) {
        if (pos + 16 > end) return 0;
        size = rd64(d, pos + 8);
        header = 16;
    } else if (size == 0) {
        size = (uint64_t)(end - pos);
    }
    if (size < header || (uint64_t)pos + size > (uint64_t)end) return 0;
    b->start = pos;
    b->size = (size_t)size;
    b->data_start = pos + header;
    memcpy(b->type, d + pos + 4, 4);
    b->type[4] = '\0';
    return 1;
}

static int find_box(const uint8_t *d, size_t start, size_t end, const char *type, ZTBox *out) {
    size_t pos = start;
    size_t limit = end;
    while (pos + 8 <= limit) {
        ZTBox b;
        if (!read_box(d, pos, limit, &b)) return 0;
        if (memcmp(b.type, type, 4) == 0) {
            *out = b;
            return 1;
        }
        size_t next = b.start + b.size;
        if (next <= pos) return 0;
        pos = next;
    }
    return 0;
}

static int make_ctr(const uint8_t *key, size_t key_len, const uint8_t iv16[16], CCCryptorRef *out) {
    CCCryptorStatus st = CCCryptorCreateWithMode(
        kCCEncrypt,
        kCCModeCTR,
        kCCAlgorithmAES,
        ccNoPadding,
        iv16,
        key,
        key_len,
        NULL,
        0,
        0,
        kCCModeOptionCTR_BE,
        out
    );
    return st == kCCSuccess && *out != NULL;
}

static int decrypt_track(uint8_t *d, size_t len, ZTBox trak,
                         const uint8_t *key, size_t key_len,
                         char *errbuf, size_t errbuf_len) {
    ZTBox mdia, minf, stbl, stsd;
    if (!find_box(d, trak.data_start, trak.start + trak.size, "mdia", &mdia)) return 0;
    if (!find_box(d, mdia.data_start, mdia.start + mdia.size, "minf", &minf)) return 0;
    if (!find_box(d, minf.data_start, minf.start + minf.size, "stbl", &stbl)) return 0;
    if (!find_box(d, stbl.data_start, stbl.start + stbl.size, "stsd", &stsd)) return 0;

    size_t stbl_end = stbl.start + stbl.size;
    size_t stsd_end = stsd.start + stsd.size;
    size_t entry_start = stsd.data_start + 8;
    if (entry_start + 8 > stsd_end) return 0;

    uint32_t entry_size = rd32(d, entry_start);
    if (entry_size < 36) return 0;
    if (memcmp(d + entry_start + 4, "enca", 4) != 0) return 0;

    size_t entry_end = entry_start + entry_size;
    if (entry_end > stsd_end) entry_end = stsd_end;
    size_t child_start = entry_start + 36;
    if (child_start > entry_end) return 0;

    ZTBox sinf;
    int has_sinf = find_box(d, child_start, entry_end, "sinf", &sinf);
    int iv_size = 0;
    uint8_t kid[16];
    memset(kid, 0, sizeof(kid));

    if (has_sinf) {
        ZTBox schi, tenc;
        if (find_box(d, sinf.data_start, sinf.start + sinf.size, "schi", &schi) &&
            find_box(d, schi.data_start, schi.start + schi.size, "tenc", &tenc)) {
            size_t p = tenc.start + 8;
            if (p + 24 <= tenc.start + tenc.size) {
                int is_protected = d[p + 6] & 0xff;
                iv_size = d[p + 7] & 0xff;
                memcpy(kid, d + p + 8, 16);
                if (is_protected == 0) return 0;
            }
        }
    }
    (void)kid;

    if (iv_size == 0) {
        set_err(errbuf, errbuf_len, "加密音频缺少逐样本 IV");
        return -1;
    }
    if (iv_size != 8 && iv_size != 16) {
        set_err(errbuf, errbuf_len, "不支持的加密 IV 长度");
        return -1;
    }

    ZTBox senc;
    if (!find_box(d, stbl.data_start, stbl_end, "senc", &senc)) {
        set_err(errbuf, errbuf_len, "加密音频缺少 senc 信息");
        return -1;
    }
    size_t senc_end = senc.start + senc.size;
    if (senc.start + 16 > senc_end) {
        set_err(errbuf, errbuf_len, "senc 数据不完整");
        return -1;
    }
    uint32_t senc_flags = rd32(d, senc.start + 8) & 0x00ffffffu;
    uint32_t senc_count = rd32(d, senc.start + 12);

    ZTBox stsz, stsc, stco, co64;
    int has_stco = find_box(d, stbl.data_start, stbl_end, "stco", &stco);
    int has_co64 = 0;
    if (!has_stco) {
        has_co64 = find_box(d, stbl.data_start, stbl_end, "co64", &co64);
    }
    if (!find_box(d, stbl.data_start, stbl_end, "stsz", &stsz) ||
        !find_box(d, stbl.data_start, stbl_end, "stsc", &stsc) ||
        (!has_stco && !has_co64)) {
        set_err(errbuf, errbuf_len, "加密音频缺少采样表");
        return -1;
    }

    if (stsz.start + 20 > stsz.start + stsz.size || stsc.start + 16 > stsc.start + stsc.size) {
        set_err(errbuf, errbuf_len, "音频采样表不完整");
        return -1;
    }
    uint32_t sample_count = rd32(d, stsz.start + 16);
    if (sample_count != senc_count) {
        set_err(errbuf, errbuf_len, "加密样本数量不一致");
        return -1;
    }
    uint32_t constant_size = rd32(d, stsz.start + 12);
    if (sample_count == 0) {
        set_err(errbuf, errbuf_len, "音频没有加密样本");
        return -1;
    }
    if (constant_size == 0 && stsz.start + 20 + (size_t)sample_count * 4 > stsz.start + stsz.size) {
        set_err(errbuf, errbuf_len, "stsz 数据不完整");
        return -1;
    }

    uint32_t *sizes = (uint32_t *)calloc(sample_count, sizeof(uint32_t));
    uint64_t *offsets = (uint64_t *)calloc(sample_count, sizeof(uint64_t));
    if (!sizes || !offsets) {
        free(sizes);
        free(offsets);
        set_err(errbuf, errbuf_len, "内存不足");
        return -1;
    }

    for (uint32_t i = 0; i < sample_count; i++) {
        sizes[i] = constant_size != 0 ? constant_size : rd32(d, stsz.start + 20 + (size_t)i * 4);
    }

    if (stsc.start + 16 > stsc.start + stsc.size) {
        free(sizes); free(offsets);
        set_err(errbuf, errbuf_len, "stsc 数据不完整");
        return -1;
    }
    uint32_t stsc_count = rd32(d, stsc.start + 12);
    if (stsc_count == 0 || stsc.start + 16 + (size_t)stsc_count * 12 > stsc.start + stsc.size) {
        free(sizes); free(offsets);
        set_err(errbuf, errbuf_len, "stsc 数据不完整");
        return -1;
    }
    uint32_t *first_chunk = (uint32_t *)calloc(stsc_count, sizeof(uint32_t));
    uint32_t *samples_per_chunk = (uint32_t *)calloc(stsc_count, sizeof(uint32_t));
    if (!first_chunk || !samples_per_chunk) {
        free(first_chunk); free(samples_per_chunk); free(sizes); free(offsets);
        set_err(errbuf, errbuf_len, "内存不足");
        return -1;
    }
    for (uint32_t i = 0; i < stsc_count; i++) {
        size_t o = stsc.start + 16 + (size_t)i * 12;
        first_chunk[i] = rd32(d, o);
        samples_per_chunk[i] = rd32(d, o + 4);
    }

    size_t chunk_box_start = has_stco ? stco.start : co64.start;
    size_t chunk_box_end = has_stco ? (stco.start + stco.size) : (co64.start + co64.size);
    if (chunk_box_start + 16 > chunk_box_end) {
        free(first_chunk); free(samples_per_chunk); free(sizes); free(offsets);
        set_err(errbuf, errbuf_len, "音频块表不完整");
        return -1;
    }
    uint32_t chunk_count = rd32(d, chunk_box_start + 12);
    if (chunk_count == 0) {
        free(first_chunk); free(samples_per_chunk); free(sizes); free(offsets);
        set_err(errbuf, errbuf_len, "音频块表为空");
        return -1;
    }

    uint64_t *chunk_offsets = (uint64_t *)calloc(chunk_count, sizeof(uint64_t));
    if (!chunk_offsets) {
        free(first_chunk); free(samples_per_chunk); free(sizes); free(offsets);
        set_err(errbuf, errbuf_len, "内存不足");
        return -1;
    }
    if (has_stco) {
        if (chunk_box_start + 16 + (size_t)chunk_count * 4 > chunk_box_end) {
            free(chunk_offsets); free(first_chunk); free(samples_per_chunk); free(sizes); free(offsets);
            set_err(errbuf, errbuf_len, "stco 数据不完整");
            return -1;
        }
        for (uint32_t i = 0; i < chunk_count; i++) {
            chunk_offsets[i] = (uint64_t)rd32(d, chunk_box_start + 16 + (size_t)i * 4);
        }
    } else {
        if (chunk_box_start + 16 + (size_t)chunk_count * 8 > chunk_box_end) {
            free(chunk_offsets); free(first_chunk); free(samples_per_chunk); free(sizes); free(offsets);
            set_err(errbuf, errbuf_len, "co64 数据不完整");
            return -1;
        }
        for (uint32_t i = 0; i < chunk_count; i++) {
            chunk_offsets[i] = rd64(d, chunk_box_start + 16 + (size_t)i * 8);
        }
    }

    uint32_t s_idx = 0;
    for (uint32_t c = 1; c <= chunk_count && s_idx < sample_count; c++) {
        uint32_t spc = samples_per_chunk[0];
        for (uint32_t i = 0; i < stsc_count; i++) {
            if (c >= first_chunk[i]) spc = samples_per_chunk[i];
        }
        uint64_t off = chunk_offsets[c - 1];
        for (uint32_t j = 0; j < spc && s_idx < sample_count; j++) {
            if (off > (uint64_t)len || (uint64_t)sizes[s_idx] > (uint64_t)len - off) {
                free(chunk_offsets); free(first_chunk); free(samples_per_chunk); free(sizes); free(offsets);
                set_err(errbuf, errbuf_len, "音频采样偏移越界");
                return -1;
            }
            offsets[s_idx] = off;
            off += sizes[s_idx];
            s_idx++;
        }
    }
    if (s_idx != sample_count) {
        free(chunk_offsets); free(first_chunk); free(samples_per_chunk); free(sizes); free(offsets);
        set_err(errbuf, errbuf_len, "音频采样表不完整");
        return -1;
    }

    size_t p = senc.start + 16;
    for (uint32_t i = 0; i < sample_count; i++) {
        if (p + (size_t)iv_size > senc_end) {
            free(chunk_offsets); free(first_chunk); free(samples_per_chunk); free(sizes); free(offsets);
            set_err(errbuf, errbuf_len, "senc 数据不完整");
            return -1;
        }
        uint8_t iv16[16];
        memset(iv16, 0, sizeof(iv16));
        memcpy(iv16, d + p, (size_t)iv_size);
        p += (size_t)iv_size;

        CCCryptorRef cryptor = NULL;
        if (!make_ctr(key, key_len, iv16, &cryptor)) {
            free(chunk_offsets); free(first_chunk); free(samples_per_chunk); free(sizes); free(offsets);
            set_err(errbuf, errbuf_len, "无法初始化解密器");
            return -1;
        }

        size_t off = (size_t)offsets[i];
        int failed = 0;

        if ((senc_flags & 2u) == 0) {
            size_t enc_len = (size_t)sizes[i];
            if (enc_len > 0) {
                if (off + enc_len > len) {
                    failed = 1;
                } else {
                    uint8_t *tmp = (uint8_t *)malloc(enc_len);
                    if (!tmp) {
                        failed = 1;
                    } else {
                        size_t moved = 0;
                        CCCryptorStatus st = CCCryptorUpdate(cryptor, d + off, enc_len, tmp, enc_len, &moved);
                        if (st != kCCSuccess || moved != enc_len) {
                            failed = 1;
                        } else {
                            memcpy(d + off, tmp, enc_len);
                        }
                        free(tmp);
                    }
                }
            }
        } else {
            if (p + 2 > senc_end) {
                failed = 1;
            } else {
                uint16_t n = rd16(d, p);
                p += 2;
                for (uint16_t j = 0; j < n; j++) {
                    if (p + 6 > senc_end) { failed = 1; break; }
                    uint16_t clear_len = rd16(d, p);
                    uint32_t enc_len = rd32(d, p + 2);
                    p += 6;
                    if ((uint64_t)off + (uint64_t)clear_len + (uint64_t)enc_len > (uint64_t)len) {
                        failed = 1;
                        break;
                    }
                    off += clear_len;
                    if (enc_len > 0) {
                        uint8_t *tmp = (uint8_t *)malloc(enc_len);
                        if (!tmp) { failed = 1; break; }
                        size_t moved = 0;
                        CCCryptorStatus st = CCCryptorUpdate(cryptor, d + off, enc_len, tmp, enc_len, &moved);
                        if (st != kCCSuccess || moved != enc_len) {
                            failed = 1;
                            free(tmp);
                            break;
                        }
                        memcpy(d + off, tmp, enc_len);
                        free(tmp);
                        off += enc_len;
                    }
                }
            }
        }

        if (!failed) {
            uint8_t tail[32];
            size_t tail_moved = 0;
            CCCryptorStatus st = CCCryptorFinal(cryptor, tail, sizeof(tail), &tail_moved);
            if (st != kCCSuccess || tail_moved != 0) failed = 1;
        }
        CCCryptorRelease(cryptor);

        if (failed) {
            free(chunk_offsets); free(first_chunk); free(samples_per_chunk); free(sizes); free(offsets);
            set_err(errbuf, errbuf_len, "音频样本解密失败");
            return -1;
        }
    }

    free(chunk_offsets);
    free(first_chunk);
    free(samples_per_chunk);
    free(sizes);
    free(offsets);

    /* Convert encrypted sample entry to plain mp4a and neutralise CENC boxes in place. */
    memcpy(d + entry_start + 4, "mp4a", 4);
    if (has_sinf) memcpy(d + sinf.start + 4, "free", 4);
    memcpy(d + senc.start + 4, "free", 4);

    ZTBox saiz, saio;
    if (find_box(d, stbl.data_start, stbl_end, "saiz", &saiz)) {
        memcpy(d + saiz.start + 4, "free", 4);
    }
    if (find_box(d, stbl.data_start, stbl_end, "saio", &saio)) {
        memcpy(d + saio.start + 4, "free", 4);
    }
    return 1;
}

int zt_cenc_decrypt(uint8_t *data, size_t len,
                    const uint8_t *key, size_t key_len,
                    char *errbuf, size_t errbuf_len) {
    if (!data || len < 32) {
        set_err(errbuf, errbuf_len, "音频文件过小");
        return -1;
    }
    if (!key || (key_len != 16 && key_len != 24 && key_len != 32)) {
        set_err(errbuf, errbuf_len, "解密密钥无效");
        return -1;
    }

    ZTBox moov;
    if (!find_box(data, 0, len, "moov", &moov)) {
        set_err(errbuf, errbuf_len, "不是有效的 MP4 音频");
        return -1;
    }

    int decrypted_any = 0;
    size_t pos = moov.data_start;
    size_t end = moov.start + moov.size;
    while (pos + 8 <= end) {
        ZTBox box;
        if (!read_box(data, pos, end, &box)) break;
        if (memcmp(box.type, "trak", 4) == 0) {
            int r = decrypt_track(data, len, box, key, key_len, errbuf, errbuf_len);
            if (r < 0) return -1;
            if (r > 0) decrypted_any = 1;
        }
        size_t next = box.start + box.size;
        if (next <= pos) break;
        pos = next;
    }

    if (!decrypted_any) {
        set_err(errbuf, errbuf_len, "音频未找到加密轨道");
        return -1;
    }
    return 0;
}