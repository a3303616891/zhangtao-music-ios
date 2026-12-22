#ifndef ZT_CENC_DECRYPTOR_H
#define ZT_CENC_DECRYPTOR_H

#include <stdint.h>
#include <stddef.h>

#ifdef __cplusplus
extern "C" {
#endif

/// Decrypts every encrypted audio sample of an MP4 CENC (AES-CTR) track in place,
/// switches the sample entry from enca to mp4a and neutralises CENC boxes.
/// Returns 0 on success, -1 on error (errbuf contains a UTF-8 message).
int zt_cenc_decrypt(uint8_t *data, size_t len,
                    const uint8_t *key, size_t key_len,
                    char *errbuf, size_t errbuf_len);

#ifdef __cplusplus
}
#endif

#endif