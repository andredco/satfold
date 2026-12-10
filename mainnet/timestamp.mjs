// OpenTimestamps paths end at the tx Merkle root stored in a Bitcoin block header.
// Each intermediate txid is checked on the same path as the archived file digest.
const hex = (bytes) =>
  Array.from(bytes, (v) => v.toString(16).padStart(2, '0')).join('');
function decode(value) {
  if (typeof value !== 'string' || !/^(?:[\da-f]{2})+$/.test(value))
    throw Error('Invalid proof bytes.');
  return Uint8Array.from(value.match(/../g), (v) => Number.parseInt(v, 16));
}
const digest = async (bytes) =>
  new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
const reverseHex = (bytes) => hex(bytes.slice().reverse());
function append(left, right) {
  const data = new Uint8Array(left.length + right.length);
  data.set(left);
  data.set(right, left.length);
  return data;
}
export async function verifyTimestamp(archiveBytes, proof) {
  const fileHash = await digest(archiveBytes);
  if (hex(fileHash) !== proof.sha256 || !proof.paths?.length)
    throw Error('The archive does not match the receipt.');
  return Promise.all(
    proof.paths.map(async (path) => {
      const header = decode(path.header);
      if (
        header.length !== 80 ||
        reverseHex(await digest(await digest(header))) !== path.blockHash
      )
        throw Error('Bitcoin header hash mismatch.');
      let value = fileHash;
      let found = false;
      for (let i = 0; i < path.operations.length; i++) {
        const [name, arg] = path.operations[i];
        if (name === 'sha256') value = await digest(value);
        else if (name === 'append') value = append(value, decode(arg));
        else if (name === 'prepend') value = append(decode(arg), value);
        else throw Error('Unknown timestamp operation.');
        if (i + 1 === path.txidStep) found = reverseHex(value) === path.txid;
      }
      if (!found || hex(value) !== hex(header.slice(36, 68)))
        throw Error(
          'The timestamp path does not reach the transaction and block root.',
        );
      return {
        height: path.height,
        blockHash: path.blockHash,
        txid: path.txid,
        sha256: proof.sha256,
      };
    }),
  );
}
