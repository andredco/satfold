const hash = /^[0-9a-f]{64}$/;
const inscription = /^[0-9a-f]{64}i(0|[1-9]\d{0,8})$/;
const height = /^\d{1,9}$/;

export const terminalCommands = [
  ['blocks', 'Browse the six latest blocks'],
  ['tip', 'Verify the latest block header'],
  ['fees', 'Estimate a confirmation fee rate'],
  ['mempool', 'Inspect pending transactions'],
  ['block <height or hash>', 'Check a block and its proof of work'],
  ['tx <txid>', 'Verify transaction inclusion'],
  ['inscription <id>', 'Check an inscription and witness'],
  ['verify <id>', 'Check a Satfold launch across chains'],
  ['help', 'Show available commands'],
  ['clear', 'Clear the console'],
];

export function parseBitcoinCommand(input) {
  const text = String(input ?? '').trim().toLowerCase();
  if (!text || text.length > 150) throw Error('Enter a command or paste a Bitcoin record ID.');
  if (height.test(text)) return { command: 'block', argument: text };
  if (inscription.test(text)) return { command: 'inscription', argument: text };
  if (hash.test(text)) return { command: 'lookup', argument: text };
  const [command, argument, extra] = text.split(/\s+/);
  const usage = terminalCommands.find(([example]) => example.split(' ')[0] === command)?.[0];
  if (!usage) throw Error('Unknown command. Type help for the command list.');
  const requiresArgument = usage.includes('<');
  if (extra || requiresArgument !== Boolean(argument)) throw Error('Use ' + usage + '.');
  if (command === 'block' && !height.test(argument) && !hash.test(argument)) throw Error('Use a block height or a 64-character block hash.');
  if (command === 'tx' && !hash.test(argument)) throw Error('Use a 64-character Bitcoin transaction ID.');
  if ((command === 'inscription' || command === 'verify') && !inscription.test(argument))
    throw Error('Use a reveal transaction ID followed by i and its inscription index.');
  return { command, ...(argument && { argument }) };
}
