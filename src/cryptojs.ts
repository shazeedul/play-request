import * as C from "crypto-es";

/**
 * Postman scripts use CryptoJS (`CryptoJS.HmacSHA256(...)`, `CryptoJS.enc.Hex`, `CryptoJS.AES`...). crypto-es is the
 * maintained port but exports everything flat, so this adds the namespaces the old API has.
 */
export const CryptoJS = {
  ...C,
  enc: { Hex: C.Hex, Latin1: C.Latin1, Utf8: C.Utf8, Utf16: C.Utf16, Utf16BE: C.Utf16BE, Utf16LE: C.Utf16LE, Base64: C.Base64, Base64url: C.Base64url },
  mode: { CBC: C.CBC, CFB: C.CFB, CTR: C.CTR, CTRGladman: C.CTRGladman, ECB: C.ECB, OFB: C.OFB },
  pad: { Pkcs7: C.Pkcs7, AnsiX923: C.AnsiX923, Iso10126: C.Iso10126, Iso97971: C.Iso97971, NoPadding: C.NoPadding, ZeroPadding: C.ZeroPadding },
  lib: { WordArray: C.WordArray, CipherParams: C.CipherParams, Base: C.Base },
  format: { OpenSSL: C.OpenSSLFormatter, Hex: C.HexFormatter },
  kdf: { OpenSSL: C.OpenSSLKdf },
};
