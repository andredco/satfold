import test from 'node:test';
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { createHash, generateKeyPairSync } from 'node:crypto';
import { PublicKey } from '@solana/web3.js';
import bs58 from 'bs58';
import {
  prepareLaunchCommitment,
  encodeLaunchInscription,
  decodeLaunchInscription,
  verifyLaunchTransaction,
  verifyPoolAllocation,
  inspectMainnetLaunch,
} from './profile.mjs';

const program = 'dbcij3LWUppWqq96dh6gJWwBifmcGfLSB5D4DuSMaqN';
const wbtc = '5XZw2LKTyrfvfiskJ78AMpackRjPcyCif1WhUsPDuVqQ';
const token = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
const system = '11111111111111111111111111111111';
const memoProgram = 'MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr';
const key = (n) => new PublicKey(Buffer.alloc(32, n)).toBase58();
function pda(text, ...keys) {
  return PublicKey.findProgramAddressSync(
    [Buffer.from(text), ...keys.map((k) => new PublicKey(k).toBuffer())],
    new PublicKey(program),
  )[0].toBase58();
}
const mint = key(1),
  config = key(2),
  creator = key(3);
const pool = pda(
  'pool',
  config,
  ...[mint, wbtc].sort((a, b) => Buffer.compare(bs58.decode(b), bs58.decode(a))),
);
const baseVault = pda('token_vault', mint, pool),
  quoteVault = pda('token_vault', wbtc, pool);
const authority = pda('pool_authority');
const owner = generateKeyPairSync('ml-dsa-44')
  .publicKey.export({ format: 'der', type: 'spki' })
  .toString('base64');
const inputs = {
  mint,
  pool,
  config,
  configHash: 'a'.repeat(64),
  creator,
  cap: '1000000000000000',
  solanaAllocation: '500000000000000',
  decimals: 6,
  owner,
  name: 'Reference',
  symbol: 'REF',
};
const { manifest, memo } = prepareLaunchCommitment(inputs, 'kilnmark/dbc-1');
const signature = bs58.encode(Buffer.alloc(64, 4));
const parsed = (programId, type, info) => ({ programId, parsed: { type, info } });

function fixture() {
  const discriminator = createHash('sha256')
    .update('global:initialize_virtual_pool_with_spl_token')
    .digest()
    .subarray(0, 8);
  const params = [manifest.name, manifest.symbol, 'https://example.org/meta'].map((t) => {
    const size = Buffer.alloc(4);
    size.writeUInt32LE(Buffer.byteLength(t));
    return Buffer.concat([size, Buffer.from(t)]);
  });
  const init = {
    programId: program,
    data: bs58.encode(Buffer.concat([discriminator, ...params])),
    accounts: [
      config,
      authority,
      creator,
      mint,
      wbtc,
      pool,
      baseVault,
      quoteVault,
      key(5),
      key(6),
      creator,
      token,
      token,
      system,
    ],
  };
  return {
    slot: 27,
    transaction: {
      signatures: [signature],
      message: {
        accountKeys: [creator, mint].map((pubkey) => ({ pubkey, signer: true })),
        instructions: [init, { programId: memoProgram, parsed: memo }],
      },
    },
    meta: {
      err: null,
      innerInstructions: [
        {
          index: 0,
          instructions: [
            parsed(system, 'createAccount', { newAccount: mint, space: 82, owner: token }),
            parsed(token, 'initializeMint2', { mint, mintAuthority: authority, decimals: manifest.decimals }),
            parsed(token, 'mintTo', {
              mint,
              account: baseVault,
              mintAuthority: authority,
              amount: manifest.solanaAllocation,
            }),
            parsed(token, 'setAuthority', {
              mint,
              authority,
              authorityType: 'mintTokens',
              newAuthority: null,
            }),
          ],
        },
      ],
    },
  };
}

test('genesis bytes bind the exact pool, authority key, supply and Solana transaction', () => {
  const wire = encodeLaunchInscription(manifest, signature);
  assert.deepEqual(decodeLaunchInscription(Buffer.from(wire)), { manifest, signature });
  assert.throws(() => decodeLaunchInscription(Buffer.from('\uFEFF' + wire)), /canonical/);
  assert.throws(() => decodeLaunchInscription(Buffer.from(wire.replace('{"', '{ "'))), /canonical/);
  assert.throws(
    () => decodeLaunchInscription(Buffer.from(wire.replace('"op":', '"op":"other","op":'))),
    /canonical/,
  );
  assert.throws(() => encodeLaunchInscription({ ...manifest, quoteMint: mint }, signature), /quoteMint/);
  assert.throws(() => prepareLaunchCommitment({ ...inputs, pool: mint }), /pool/);
  assert.throws(() => prepareLaunchCommitment({ ...inputs, owner: owner.slice(0, 37) }), /ML-DSA/);
  assert.throws(() => prepareLaunchCommitment({ ...inputs, cap: inputs.solanaAllocation }), /allocation/);
  // A committer cannot enlarge either tranche by changing the total, split or denomination.
  for (const update of [{cap:'2000000000000000'}, {solanaAllocation:'700000000000000'}, {decimals:8}]) {
    assert.throws(() => prepareLaunchCommitment({ ...inputs, ...update }), /fixed allocation/);
    assert.throws(() => encodeLaunchInscription({ ...manifest, ...update }, signature), /fixed allocation/);
  }
});
test('SPL DBC initialization must sign the committed token identity and revoke issuance', () => {
  assert.equal(verifyLaunchTransaction(manifest, signature, fixture()).slot, 27);
  const mutate = (...changes) => {
    const tx = fixture();
    for (const change of changes) change(tx);
    assert.throws(() => verifyLaunchTransaction(manifest, signature, tx));
  };
  mutate((tx) => (tx.transaction.message.instructions[0].accounts[4] = creator));
  mutate((tx) => (tx.transaction.message.instructions[1].parsed = 'unrelated'));
  mutate((tx) => tx.transaction.message.accountKeys.pop());
  mutate((tx) => (tx.meta.innerInstructions[0].instructions[2].parsed.info.account = creator));
  mutate((tx) => (tx.meta.innerInstructions[0].instructions[3].parsed.info.newAuthority = creator));
  mutate((tx) =>
    tx.meta.innerInstructions[0].instructions.push(parsed(token, 'burn', { mint, amount: '1' })),
  );
  mutate((tx) => tx.meta.innerInstructions[0].instructions.push({ programId: token, data: '1' }));
  assert.throws(
    () =>
      verifyLaunchTransaction(
        {
          ...manifest,
          owner: generateKeyPairSync('ml-dsa-44')
            .publicKey.export({ format: 'der', type: 'spki' })
            .toString('base64'),
        },
        signature,
        fixture(),
      ),
    /memo/,
  );
});
test('both sides account in base units and future graduation may not alter issued supply', () => {
  const proof = {
    pool,
    baseMint: mint,
    config,
    creator,
    quoteMint: wbtc,
    configHash: manifest.configHash,
    baseVault,
    quoteVault,
    wbtcPair: true,
    fixedTokenSupplyFlag: 1,
    tokenType: 0,
    migrationOption: 1,
    tokenUpdateAuthority: 1,
    baseDecimals: 6,
    preMigrationTokenSupply: manifest.solanaAllocation,
    postMigrationTokenSupply: manifest.solanaAllocation,
  };
  const info = {
    owner: token,
    data: {
      parsed: {
        type: 'mint',
        info: { mintAuthority: null, freezeAuthority: null, decimals: 6, supply: manifest.solanaAllocation },
      },
    },
  };
  assert.equal(verifyPoolAllocation(manifest, proof, info).bitcoinAtGenesis, '500000000000000');
  assert.throws(
    () => verifyPoolAllocation(manifest, { ...proof, postMigrationTokenSupply: '1' }, info),
    /migration/,
  );
  assert.throws(
    () => verifyPoolAllocation(manifest, { ...proof, tokenUpdateAuthority: 3 }, info),
    /authority/,
  );
  assert.throws(
    () => verifyPoolAllocation(manifest, { ...proof, configHash: '0'.repeat(64) }, info),
    /config/,
  );
  const active = structuredClone(info);
  active.data.parsed.info.mintAuthority = creator;
  assert.throws(() => verifyPoolAllocation(manifest, proof, active), /authorities/);
});
test('arbitrary mainnet record identifiers fail closed before RPC', async () => {
  const result = await inspectMainnetLaunch({ inscriptionId: 'not-a-receipt' });
  assert.equal(result.status, 'invalid');
  assert.equal(result.ok, false);
  assert.equal(result.checks[0].status, 'failed');
});
