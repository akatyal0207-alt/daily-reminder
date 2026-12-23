/**
 * ES256 (ECDSA P-256 + SHA-256) and RFC 6979 deterministic nonces, in plain JavaScript.
 * Apps Script V8 has no Web Crypto and no ECDSA helper. Web Push VAPID (RFC 8292) requires ES256.
 * Payload-less pushes need only this signature — no AES-GCM. Do not put private keys in the repo.
 */

var ES256_P = BigInt('0xffffffff00000001000000000000000000000000ffffffffffffffffffffffff');
var ES256_A = ES256_P - BigInt('3');
var ES256_N = BigInt('0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551');
var ES256_G = {
  x: BigInt('0x6b17d1f2e12c4247f8bce6e563a440f277037d812deb33a0f4a13945d898c296'),
  y: BigInt('0x4fe342e2fe1a7f9b8ee7eb4a7c0f9e162bce33576b315ececbb6406837bf51f5')
};

function es256Mod_(a, m) {
  var r = a % m;
  return r >= BigInt('0') ? r : r + m;
}

function es256Inv_(a, m) {
  var t = BigInt('0'), nt = BigInt('1'), r = m, nr = es256Mod_(a, m);
  while (nr !== BigInt('0')) {
    var q = r / nr;
    var ot = t; t = nt; nt = ot - q * nt;
    var orr = r; r = nr; nr = orr - q * nr;
  }
  if (r !== BigInt('1')) throw new Error('not invertible');
  if (t < BigInt('0')) t += m;
  return t;
}

function es256Add_(P, Q) {
  if (!P) return Q;
  if (!Q) return P;
  if (P.x === Q.x) {
    if ((P.y + Q.y) % ES256_P === BigInt('0')) return null;
    return es256Dbl_(P);
  }
  var lam = es256Mod_((Q.y - P.y) * es256Inv_(es256Mod_(Q.x - P.x, ES256_P), ES256_P), ES256_P);
  var x = es256Mod_(lam * lam - P.x - Q.x, ES256_P);
  var y = es256Mod_(lam * (P.x - x) - P.y, ES256_P);
  return { x: x, y: y };
}

function es256Dbl_(P) {
  if (!P) return null;
  if (P.y === BigInt('0')) return null;
  var lam = es256Mod_((BigInt('3') * P.x * P.x + ES256_A) * es256Inv_(es256Mod_(BigInt('2') * P.y, ES256_P), ES256_P), ES256_P);
  var x = es256Mod_(lam * lam - BigInt('2') * P.x, ES256_P);
  var y = es256Mod_(lam * (P.x - x) - P.y, ES256_P);
  return { x: x, y: y };
}

function es256Mul_(k, P) {
  var n = k;
  var R = null;
  var Q = { x: P.x, y: P.y };
  while (n > BigInt('0')) {
    if (n & BigInt('1')) R = es256Add_(R, Q);
    Q = es256Dbl_(Q);
    n >>= BigInt('1');
  }
  return R;
}

function es256BytesToInt_(bytes) {
  var x = BigInt('0');
  for (var i = 0; i < bytes.length; i++) x = (x << BigInt('8')) + BigInt(bytes[i] & 255);
  return x;
}

function es256IntToBytes_(num, len) {
  var out = [];
  var x = num;
  for (var i = 0; i < len; i++) { out.push(Number(x & BigInt('255'))); x >>= BigInt('8'); }
  out.reverse();
  return out;
}

function es256Sha256_(data) {
  var K = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
  ];
  var H = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
  var bytes = data.slice();
  var bitLen = bytes.length * 8;
  bytes.push(0x80);
  while ((bytes.length % 64) !== 56) bytes.push(0);
  bytes.push(0, 0, 0, 0, (bitLen >>> 24) & 255, (bitLen >>> 16) & 255, (bitLen >>> 8) & 255, bitLen & 255);
  var rotr = function (x, n) { return ((x >>> n) | (x << (32 - n))) >>> 0; };
  for (var i = 0; i < bytes.length; i += 64) {
    var w = [];
    for (var t = 0; t < 16; t++) {
      w[t] = ((bytes[i + t * 4] << 24) | (bytes[i + t * 4 + 1] << 16) | (bytes[i + t * 4 + 2] << 8) | bytes[i + t * 4 + 3]) >>> 0;
    }
    for (var t2 = 16; t2 < 64; t2++) {
      var s0 = (rotr(w[t2 - 15], 7) ^ rotr(w[t2 - 15], 18) ^ (w[t2 - 15] >>> 3)) >>> 0;
      var s1 = (rotr(w[t2 - 2], 17) ^ rotr(w[t2 - 2], 19) ^ (w[t2 - 2] >>> 10)) >>> 0;
      w[t2] = (w[t2 - 16] + s0 + w[t2 - 7] + s1) >>> 0;
    }
    var a = H[0], b = H[1], c = H[2], d = H[3], e = H[4], f = H[5], g = H[6], h = H[7];
    for (var t3 = 0; t3 < 64; t3++) {
      var S1 = (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) >>> 0;
      var ch = ((e & f) ^ ((~e) & g)) >>> 0;
      var temp1 = (h + S1 + ch + K[t3] + w[t3]) >>> 0;
      var S0 = (rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) >>> 0;
      var maj = ((a & b) ^ (a & c) ^ (b & c)) >>> 0;
      var temp2 = (S0 + maj) >>> 0;
      h = g; g = f; f = e; e = (d + temp1) >>> 0; d = c; c = b; b = a; a = (temp1 + temp2) >>> 0;
    }
    H[0] = (H[0] + a) >>> 0; H[1] = (H[1] + b) >>> 0; H[2] = (H[2] + c) >>> 0; H[3] = (H[3] + d) >>> 0;
    H[4] = (H[4] + e) >>> 0; H[5] = (H[5] + f) >>> 0; H[6] = (H[6] + g) >>> 0; H[7] = (H[7] + h) >>> 0;
  }
  var out = [];
  for (var hi = 0; hi < 8; hi++) {
    out.push((H[hi] >>> 24) & 255, (H[hi] >>> 16) & 255, (H[hi] >>> 8) & 255, H[hi] & 255);
  }
  return out;
}

function es256Hmac_(key, msg) {
  var k = key.slice();
  if (k.length > 64) k = es256Sha256_(k);
  while (k.length < 64) k.push(0);
  var o = [], i = [];
  for (var n = 0; n < 64; n++) { o.push(k[n] ^ 0x5c); i.push(k[n] ^ 0x36); }
  return es256Sha256_(o.concat(es256Sha256_(i.concat(msg))));
}

function es256Utf8_(s) {
  var out = [];
  var str = String(s);
  for (var i = 0; i < str.length; i++) {
    var c = str.charCodeAt(i);
    if (c < 0x80) out.push(c);
    else if (c < 0x800) { out.push(0xc0 | (c >> 6), 0x80 | (c & 63)); }
    else { out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63)); }
  }
  return out;
}

function es256B64UrlEncode_(bytes) {
  var alpha = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  var out = '';
  for (var i = 0; i < bytes.length; i += 3) {
    var b0 = bytes[i], b1 = i + 1 < bytes.length ? bytes[i + 1] : 0, b2 = i + 2 < bytes.length ? bytes[i + 2] : 0;
    var n = (b0 << 16) | (b1 << 8) | b2;
    out += alpha[(n >> 18) & 63] + alpha[(n >> 12) & 63];
    if (i + 1 < bytes.length) out += alpha[(n >> 6) & 63];
    if (i + 2 < bytes.length) out += alpha[n & 63];
  }
  return out;
}

function es256B64UrlDecode_(s) {
  var alpha = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  var str = String(s || '').replace(/-/g, '+').replace(/_/g, '/').replace(/\s+/g, '');
  while (str.length % 4) str += '=';
  var out = [];
  for (var i = 0; i < str.length; i += 4) {
    var c0 = alpha.indexOf(str[i]), c1 = alpha.indexOf(str[i + 1]);
    var c2 = str[i + 2] === '=' ? -1 : alpha.indexOf(str[i + 2]);
    var c3 = str[i + 3] === '=' ? -1 : alpha.indexOf(str[i + 3]);
    var n = (c0 << 18) | (c1 << 12) | ((c2 < 0 ? 0 : c2) << 6) | (c3 < 0 ? 0 : c3);
    out.push((n >> 16) & 255);
    if (c2 >= 0) out.push((n >> 8) & 255);
    if (c3 >= 0) out.push(n & 255);
  }
  return out;
}

function es256Pad32_(bytes) {
  var out = bytes.slice();
  while (out.length < 32) out.unshift(0);
  if (out.length > 32) out = out.slice(out.length - 32);
  return out;
}

function es256Rfc6979_(priv, hash) {
  var x = es256Pad32_(priv);
  var h1 = es256IntToBytes_(es256Mod_(es256BytesToInt_(hash), ES256_N), 32);
  var V = [], K = [];
  for (var i = 0; i < 32; i++) { V.push(1); K.push(0); }
  K = es256Hmac_(K, V.concat([0]).concat(x).concat(h1));
  V = es256Hmac_(K, V);
  K = es256Hmac_(K, V.concat([1]).concat(x).concat(h1));
  V = es256Hmac_(K, V);
  for (var guard = 0; guard < 8; guard++) {
    var T = [];
    while (T.length < 32) { V = es256Hmac_(K, V); T = T.concat(V); }
    T = T.slice(0, 32);
    var k = es256Mod_(es256BytesToInt_(T), ES256_N);
    if (k >= BigInt('1') && k < ES256_N) return k;
    K = es256Hmac_(K, V.concat([0]));
    V = es256Hmac_(K, V);
  }
  throw new Error('rfc6979 failed');
}

/** 64-byte raw R||S signature (IEEE P1363), low-S. */
function es256SignBytes_(privBytes, messageBytes) {
  var d = es256Mod_(es256BytesToInt_(es256Pad32_(privBytes)), ES256_N);
  if (!(d > BigInt('0'))) throw new Error('bad private key');
  var hash = es256Sha256_(messageBytes);
  var e = es256Mod_(es256BytesToInt_(hash), ES256_N);
  var k = es256Rfc6979_(es256Pad32_(privBytes), hash);
  var R = es256Mul_(k, ES256_G);
  if (!R) throw new Error('bad k');
  var r = es256Mod_(R.x, ES256_N);
  var s = es256Mod_(es256Inv_(k, ES256_N) * es256Mod_(e + r * d, ES256_N), ES256_N);
  if (r === BigInt('0') || s === BigInt('0')) throw new Error('bad signature');
  var half = ES256_N >> BigInt('1');
  if (s > half) s = ES256_N - s;
  return es256IntToBytes_(r, 32).concat(es256IntToBytes_(s, 32));
}

/** Uncompressed public key, 65 bytes, base64url. This is the VAPID applicationServerKey. */
function es256PublicUncompressed_(privB64) {
  var d = es256Mod_(es256BytesToInt_(es256Pad32_(es256B64UrlDecode_(privB64))), ES256_N);
  var P = es256Mul_(d, ES256_G);
  if (!P) throw new Error('bad private key');
  return es256B64UrlEncode_([4].concat(es256IntToBytes_(P.x, 32)).concat(es256IntToBytes_(P.y, 32)));
}

function es256SignJwt_(privB64, payloadObj) {
  var header = es256B64UrlEncode_(es256Utf8_('{"typ":"JWT","alg":"ES256"}'));
  var payload = es256B64UrlEncode_(es256Utf8_(JSON.stringify(payloadObj)));
  var input = header + '.' + payload;
  var sig = es256SignBytes_(es256B64UrlDecode_(privB64), es256Utf8_(input));
  return input + '.' + es256B64UrlEncode_(sig);
}

/**
 * Editor check: Run > es256SelfTest after VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY are set.
 * Logs whether es256PublicUncompressed_(VAPID_PRIVATE_KEY) equals VAPID_PUBLIC_KEY. Sends nothing.
 */
function es256SelfTest() {
  var props = PropertiesService.getScriptProperties();
  var priv = String(props.getProperty('VAPID_PRIVATE_KEY') || '').trim();
  var pub = String(props.getProperty('VAPID_PUBLIC_KEY') || '').trim();
  if (!priv || !pub) {
    Logger.log('es256SelfTest: set VAPID_PRIVATE_KEY and VAPID_PUBLIC_KEY first');
    return false;
  }
  var derived = es256PublicUncompressed_(priv);
  var ok = derived === pub;
  Logger.log('es256SelfTest: es256PublicUncompressed_(VAPID_PRIVATE_KEY) ' + (ok ? 'equals' : 'does not equal') + ' VAPID_PUBLIC_KEY');
  return ok;
}
