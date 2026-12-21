/* Browser-side decryption for P4 result envelopes.
 * The private key stays in the P4 browser; the platform only stores ciphertext.
 */
(() => {
  "use strict";

  function b64ToBuf(value) {
    const raw = atob(String(value || ""));
    const out = new Uint8Array(raw.length);
    for (let index = 0; index < raw.length; index += 1) out[index] = raw.charCodeAt(index);
    return out.buffer;
  }

  function hexToBuf(value) {
    const text = String(value || "").replace(/\s+/g, "");
    if (!/^[0-9a-fA-F]*$/.test(text) || text.length % 2) throw new Error("MAC 不是合法十六进制");
    const out = new Uint8Array(text.length / 2);
    for (let index = 0; index < out.length; index += 1) {
      out[index] = parseInt(text.slice(index * 2, index * 2 + 2), 16);
    }
    return out.buffer;
  }

  function concatBuffers(left, right) {
    const a = new Uint8Array(left);
    const b = new Uint8Array(right);
    const out = new Uint8Array(a.length + b.length);
    out.set(a, 0);
    out.set(b, a.length);
    return out.buffer;
  }

  function pemToDer(pem) {
    const text = String(pem || "").trim();
    if (!text.includes("BEGIN PRIVATE KEY")) {
      throw new Error("私钥文件应是 PEM（BEGIN PRIVATE KEY），请使用创建任务时下载的 .pem");
    }
    const body = text.replace(/-----BEGIN PRIVATE KEY-----/g, "")
      .replace(/-----END PRIVATE KEY-----/g, "")
      .replace(/\s+/g, "");
    return b64ToBuf(body);
  }

  async function decryptEnvelope(rawEnvelope, privatePem) {
    if (!window.crypto || !window.crypto.subtle) {
      throw new Error("当前页面不是安全上下文，浏览器未开放 WebCrypto。请用 HTTPS 或 localhost 打开 P4 页面。");
    }
    const envelope = rawEnvelope.envelope || rawEnvelope;
    if (!envelope || !envelope.wrapped_key || !envelope.iv || !envelope.ciphertext || !envelope.mac) {
      throw new Error("密文 envelope 字段不完整");
    }
    const privateKey = await window.crypto.subtle.importKey(
      "pkcs8",
      pemToDer(privatePem),
      { name: "RSA-OAEP", hash: "SHA-256" },
      false,
      ["decrypt"],
    );
    const material = new Uint8Array(await window.crypto.subtle.decrypt(
      { name: "RSA-OAEP" },
      privateKey,
      b64ToBuf(envelope.wrapped_key),
    ));
    if (material.length !== 64) throw new Error("封装的密钥材料长度不对，私钥可能不属于这个任务");
    const aesKey = await window.crypto.subtle.importKey(
      "raw", material.slice(0, 32), "AES-CTR", false, ["decrypt"]);
    const macKey = await window.crypto.subtle.importKey(
      "raw", material.slice(32), { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
    const iv = b64ToBuf(envelope.iv);
    const ciphertext = b64ToBuf(envelope.ciphertext);
    const valid = await window.crypto.subtle.verify(
      "HMAC", macKey, hexToBuf(envelope.mac), concatBuffers(iv, ciphertext));
    if (!valid) throw new Error("HMAC 校验失败：密文被改动，或私钥不属于这个任务");
    const plain = await window.crypto.subtle.decrypt(
      { name: "AES-CTR", counter: iv, length: 128 }, aesKey, ciphertext);
    return JSON.parse(new TextDecoder("utf-8").decode(plain));
  }

  window.P4Crypto = { decryptEnvelope };
})();
