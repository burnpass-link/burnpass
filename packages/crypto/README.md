# @burnpass/crypto

The encryption and link formats behind [burnpass.link](https://burnpass.link). Use it to create secrets and secret requests that the site can open, or to open ones the site made.

It uses WebCrypto only, so it runs in browsers and in Node 20.19 or later with no dependencies.

```bash
npm install @burnpass/crypto
```

## Share a secret

```ts
import { BURNPASS_ORIGIN, createLinkKey, deriveSecretKey, encrypt, shareLinkUrl } from '@burnpass/crypto';

const linkKey = createLinkKey();
const { encryptionKey, passphraseProof, keyCheck } = await deriveSecretKey(linkKey, 'optional passphrase');
const encrypted = await encrypt('staging-db-password', encryptionKey);
const body = { ...encrypted, key_check: keyCheck, passphrase_proof: passphraseProof, expires_in: '1d' };
```

Send `body` to `POST /api/secrets` (`passphrase_proof` is empty without a passphrase). It answers with the secret id, and `shareLinkUrl(BURNPASS_ORIGIN, { secretId, linkKey })` gives you the share link. The link key never goes to the server.

## Open a secret

```ts
import { BURNPASS_ORIGIN, decrypt, deriveSecretKey, readShareLink } from '@burnpass/crypto';

const { secretId, linkKey } = readShareLink(shareLink);
const { encryptionKey, passphraseProof, keyCheck } = await deriveSecretKey(linkKey, passphrase);
const body = { key_check: keyCheck, passphrase_proof: passphraseProof };

const response = await fetch(`${BURNPASS_ORIGIN}/api/secrets/${secretId}/reveal`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
});
const plaintext = await decrypt(await response.json(), encryptionKey);
```

`readShareLink` returns `null` when the path isn't `/s/<secret id>`, and throws if the text isn't a web address at all, so check with `URL.canParse` first. It returns the part after `#` without checking it, even when it is empty or has a stray character, so a link that was changed on the way still gives you its secret id. `deriveSecretKey` is what judges the link key.

The server checks `key_check` first, so a link that was changed on the way is refused without deleting the secret or using a passphrase attempt. The server asks for the passphrase proof before it hands over the ciphertext, so a wrong passphrase uses up an attempt without revealing anything.

A link key is always 43 characters of letters, digits, `-` and `_`. `deriveSecretKey` throws `InvalidLinkKeyError` for anything else, such as a link cut short or with a character added, before it works out a key. Catch that error and ask for the full link again. Don't send anything to the server with a link key that fails. Some shorter keys would still work as an AES key (22 characters decode to 16 bytes), which is why the length is checked first.

## Ask for a secret

```ts
import { createLabelKey, createRequestKeys, encrypt, importLabelKey, requestLinkUrl } from '@burnpass/crypto';

const labelKey = createLabelKey();
const { publicKey, privateKey } = await createRequestKeys();
const encryptedLabel = await encrypt('Office Wi-Fi password', await importLabelKey(labelKey));
```

The request link carries the label key and the public key. Keep the private key: only it can open the reply. The person you asked uses `encryptReply(plaintext, publicKey)`, and you open what they sent with `decryptReply(reply, privateKey)`.

## Formats

All binary values are base64url without padding.

**Secrets.** AES-256-GCM with a random 12 byte IV. The link key is 32 random bytes. Without a passphrase the link key is the AES key. With a passphrase, PBKDF2-SHA256 runs 210,000 iterations over the passphrase, salted with the link key, and produces 64 bytes. The AES key is SHA-256 of the link key followed by the first 32 of those bytes, and the last 32 bytes are the passphrase proof.

**Secret requests.** The label and requester name are encrypted with AES-256-GCM under a random 32 byte label key. The requester holds an ECDH P-256 key pair (raw public key, PKCS #8 private key). A reply uses a fresh P-256 key pair: the 256 bit ECDH shared secret goes through HKDF-SHA256, salted with the reply's public key and with the info `burnpass reply v1`, to make the AES-256-GCM key. The reply's public key is sent along with the ciphertext.

**Links.**

| Link         | Shape                                                       |
| ------------ | ----------------------------------------------------------- |
| Share link   | `/s/{secretId}#{linkKey}`                                   |
| Request link | `/r/{secretRequestId}#{labelKey}.{publicKey}`               |
| Reply link   | `/r/{secretRequestId}/reply#{labelKey}.{privateKey}.{manageToken}` |

The tests in this package include vectors made by burnpass.link itself, so a change that stops the two from agreeing fails the build.

## License

[MIT](LICENSE)
