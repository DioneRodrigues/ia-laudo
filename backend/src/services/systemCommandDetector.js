import { SYSTEM_COMMANDS } from '../config/systemCommands.js';
import { segmentTranscription } from './clinicalSegmenter.js';

export function detectSystemCommands(text, segments = segmentTranscription(text)) {
  const commands = [];
  for (const segment of segments) {
    for (const command of SYSTEM_COMMANDS) {
      const pattern = new RegExp(`\\b(?:${command.aliases.join('|')})\\b`, 'gi');
      for (const match of segment.text.matchAll(pattern)) {
        // A negated request is not an operational command.
        if (/\b(?:não|nao|nunca|sem)\s+(?:\w+\s+){0,2}$/iu.test(segment.text.slice(0, match.index))) continue;
        commands.push({ id: command.id, label: command.label, detectedText: match[0], action: command.action,
          start: segment.start + match.index, end: segment.start + match.index + match[0].length, executed: false });
      }
    }
  }
  return commands.sort((a, b) => a.start - b.start);
}

export function consumeSystemCommands(text) {
  let output = text;
  for (const command of detectSystemCommands(text).reverse()) {
    const tail = output.slice(command.end).replace(/^\s*[.!?;]?\s*/, '');
    output = `${output.slice(0, command.start).trimEnd()} ${tail}`;
  }
  return output.trim();
}
