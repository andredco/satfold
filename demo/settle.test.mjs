import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createPrivateKey, createPublicKey, createHash } from 'node:crypto';
import { registerHooks } from 'node:module';
import { address, initEccLib, networks, payments, Transaction } from 'bitcoinjs-lib';
import { Keypair, PublicKey } from '@solana/web3.js';
import { decodeBurnCheckedInstruction } from '@solana/spl-token';
import * as ecc from '@bitcoinerlab/secp256k1';
import { keyFingerprint } from '../protocol/index.mjs';

// Exercise the browser Buffer implementation against bitcoinjs-lib's plain Uint8Array scripts.
const browserBuffer = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'buffer' && context.parentURL?.includes('/client/'))
      return nextResolve('buffer/index.js', context);
    return nextResolve(specifier, context);
  },
});
const { createOwnerKey, genesisFromWitness, makeBurnTransaction, rawUnits } = await import('../client/settle.mjs');
const { SIGNET_GENESIS, prepareSignet, signSignetReveal } = await import('../client/signet.mjs');
browserBuffer.deregister();

initEccLib(ecc);
const fixture=JSON.parse(readFileSync(new URL('../public/evidence/replay.json',import.meta.url)));
const event={...fixture.events[0].event,bitcoinGenesis:SIGNET_GENESIS,solanaGenesis:'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG'};

test('holder checker extracts the registered mint from the reveal witness and binds it to its funding output',()=>{
  const to=payments.p2wpkh({hash:Buffer.alloc(20,5),network:networks.testnet}).address;
  const cp=prepareSignet(event,to,2);
  const parent=new Transaction();parent.addInput(Buffer.alloc(32,1),0);
  parent.addOutput(address.toOutputScript(cp.commitAddress,networks.testnet),10000n);
  const burn=signSignetReveal(cp,{txid:parent.getId(),vout:0,value:10000},parent.toHex());
  const reveal=Transaction.fromHex(burn.rawHex);
  assert.deepEqual(genesisFromWitness(reveal,parent,event.mint),event);
  assert.throws(()=>genesisFromWitness(reveal,parent,Keypair.generate().publicKey.toBase58()),/entered token mint/);
  parent.outs[0].value=12000n;
  assert.throws(()=>genesisFromWitness(reveal,parent,event.mint),/parent transaction/);
});

test('downloaded owner backup derives the exact recipient committed by BurnChecked and memo',()=>{
  const {owner,ownerBackup,ownerFingerprint}=createOwnerKey();
  const der=createPublicKey(createPrivateKey(ownerBackup)).export({format:'der',type:'spki'});
  assert.equal(der.toString('base64'),owner);
  assert.equal(createHash('sha256').update(der).digest('hex'),ownerFingerprint);
  const payer=Keypair.generate(),source=Keypair.generate().publicKey,mint=new PublicKey(event.mint);
  const tx=makeBurnTransaction({payer:payer.publicKey,source,mint,owner,decimals:2,amount:rawUnits('23.45',2),blockhash:Keypair.generate().publicKey.toBase58()});
  assert.equal(tx.instructions.length,2);
  const {keys,data}=decodeBurnCheckedInstruction(tx.instructions[0]);
  assert.equal(data.amount,2345n);assert.equal(data.decimals,2);
  assert.equal(keys.account.pubkey.toBase58(),source.toBase58());
  assert.equal(keys.owner.pubkey.toBase58(),payer.publicKey.toBase58());
  assert.equal(tx.instructions[1].data.toString(),'kilnmark/0.1 claim '+event.mint+' '+keyFingerprint(owner));
  for (const bad of ['1.001','-1','0','1e7','18446744073709551616']) assert.throws(()=>rawUnits(bad,2));
});
