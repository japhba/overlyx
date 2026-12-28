/**
 * AI assistance (packages/server/src/ai.ts) against a stub of the OpenRouter chat API: the
 * selection ↔ LaTeX conversions, the prompts (document context with the passage marked, macros),
 * the reply handling (fences, leading space of a completion, parsed nodes), the rate limiter.
 */
import { describe, it, expect, afterAll } from 'vitest';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import http from 'node:http';
import express from 'express';

const ROOT = join(process.env.OVERLYX_SCRATCH ?? tmpdir(), 'overlyx-ai-test');
rmSync(ROOT, { recursive: true, force: true });
mkdirSync(join(ROOT, 'projects', 'u', 'p'), { recursive: true });
process.env.OVERLYX_DATA_DIR = join(ROOT, 'data');
process.env.OVERLYX_PROJECTS_DIR = join(ROOT, 'projects');

let lastRequest: any = null;
let nextReply = '';
let failNext = false;
const stub = express();
stub.use(express.json({ limit: '10mb' }));
stub.get('/v1/key', (_req, res) => { res.json({ data: {} }); });   // the key's check
stub.post(['/chat/completions', '/v1/chat/completions'], (req, res) => {
  if (req.headers.authorization !== 'Bearer test-key') { res.status(401).json({ error: 'bad key' }); return; }
  if (failNext) { failNext = false; res.status(500).json({ error: 'down' }); return; }
  lastRequest = req.body;
  res.json({ choices: [{ message: { content: nextReply } }] });
});
const stubServer = http.createServer(stub);
await new Promise<void>(r => stubServer.listen(0, '127.0.0.1', r));
const port = (stubServer.address() as { port: number }).port;
process.env.OPENROUTER_API_URL = `http://127.0.0.1:${port}`;
process.env.OPENROUTER_API_KEY = 'test-key';
process.env.OVERLYX_LLM_UPSTREAM_OPENROUTER = `http://127.0.0.1:${port}`;   // the account's own key goes to the stub too
process.env.OVERLYX_AI_MODEL = 'google/gemini-test';

const ai = await import('../packages/server/src/ai.ts');
const { manager } = await import('../packages/server/src/docs.ts');
const { createUser } = await import('../packages/server/src/auth.ts');
const { setKey } = await import('../packages/server/src/agentkeys.ts');
// autocomplete runs on an account's own key only (ai-server-models.test.ts)
const ada = createUser('ada', 'Ada', 'pw');
await setKey(ada.id, 'openrouter', 'test-key');
const OWN = { model: 'openrouter:google/gemini-test', user: { id: ada.id } };

afterAll(() => { stubServer.close(); rmSync(ROOT, { recursive: true, force: true }); });

const file = (name: string) => join(ROOT, 'projects', 'u', 'p', name);
const PAPER = `\\documentclass{article}
\\newcommand{\\bW}{\\mathbf{W}}
\\begin{document}
\\section{Introduction}

Recurrent networks with weights $\\bW$ show rich dynamics. We study the Lyapunov exponent $\\lambda$ of such networks.

The variance of the weights is $\\sigma^2$, and the gain $g$ controls the transition to chaos.
\\end{document}
`;
writeFileSync(file('paper.tex'), PAPER);
const doc = await manager.open('u/p/paper.tex');

const par = (text: string) => ({ type: 'paragraph', attrs: { layout: 'Standard', depth: 0 }, content: [{ type: 'text', text }] });

describe('selection ↔ LaTeX', () => {
  it('writes inline content (text + formula) as LaTeX', () => {
    const tex = ai.selectionToTex(doc, [{ type: 'text', text: 'the gain ' }, { type: 'math_inline', attrs: { latex: 'g', delim: '$' } }, { type: 'text', text: ' controls it' }]);
    expect(tex).toBe('the gain $g$ controls it');
  });
  it('writes whole paragraphs, without the settings line', () => {
    const tex = ai.selectionToTex(doc, [par('First paragraph.'), par('Second one.')]);
    expect(tex).toBe('First paragraph.\n\nSecond one.');
    expect(tex).not.toContain('overlyx-settings');
  });
  it('parses LaTeX into editor nodes (formulas become math_inline nodes)', () => {
    const nodes = ai.texToPm(doc, 'The exponent $\\lambda > 0$ grows.');
    expect(nodes).toHaveLength(1);
    const types = nodes[0].content!.map(n => n.type);
    expect(types).toEqual(['text', 'math_inline', 'text']);
    expect(nodes[0].content![1].attrs!.latex).toBe('\\lambda > 0');
  });
});

describe('locate (whitespace-insensitive search)', () => {
  it('finds a passage that the writer re-wrapped', () => {
    const hay = 'alpha beta\ngamma delta epsilon\nzeta';
    const r = ai.locate(hay, 'beta gamma   delta');
    expect(r).not.toBeNull();
    expect(hay.slice(r!.start, r!.end)).toBe('beta\ngamma delta');
  });
  it('returns null when absent', () => { expect(ai.locate('abc', 'xyz')).toBeNull(); });
});

describe('rewrite', () => {
  it('sends the document with the passage marked and the macros, and returns parsed nodes', async () => {
    nextReply = 'The gain $g$ governs the onset of chaos.';
    const r = await ai.rewrite(doc, { instruction: 'make it crisper', content: [{ type: 'text', text: 'the gain ' }, { type: 'math_inline', attrs: { latex: 'g', delim: '$' } }, { type: 'text', text: ' controls the transition to chaos' }] });
    expect(r.original).toBe('the gain $g$ controls the transition to chaos');
    expect(r.tex).toBe(nextReply);
    expect(r.nodes[0].content!.map(n => n.type)).toEqual(['text', 'math_inline', 'text']);
    expect(lastRequest.model).toBe('google/gemini-test');
    const user = lastRequest.messages[1].content as string;
    // the writer wraps lines at ~80 columns: the markers sit around the re-wrapped passage
    expect(user.replace(/\s+/g, ' ')).toContain('⟦SELECTION⟧the gain $g$ controls the transition to chaos⟦/SELECTION⟧');
    expect(user).toContain('\\bW = \\mathbf{W}');
    expect(user).toContain('make it crisper');
    expect(lastRequest.messages[0].content).toContain('OverLyX');
  });
  it('strips a code fence and handles an empty selection (insert at cursor)', async () => {
    nextReply = '```latex\nWe conclude with an outlook.\n```';
    const r = await ai.rewrite(doc, { instruction: 'write a closing sentence', content: [] });
    expect(r.tex).toBe('We conclude with an outlook.');
    expect(r.original).toBe('');
    expect(lastRequest.messages[1].content).toContain('(empty — insert new text at the cursor)');
  });
  it('marks the cursor in the document when nothing is selected', async () => {
    nextReply = 'inserted sentence.';
    await ai.rewrite(doc, { instruction: 'add a sentence', content: [], before: 'The variance of the weights is $\\sigma^2$, and the gain $g$ controls the transition to chaos.', after: '' });
    const user = (lastRequest.messages[1].content as string).replace(/\s+/g, ' ');
    expect(user).toContain('controls the transition to chaos.⟦CURSOR⟧');
    expect(lastRequest.messages[0].content).toContain('marked ⟦CURSOR⟧');
  });
  it('rewrites a formula: math LaTeX without delimiters', async () => {
    nextReply = '$\\frac{1}{2}\\sigma^{2}$';
    const r = await ai.rewrite(doc, { instruction: 'as a fraction', content: [], math: { latex: '\\sigma^2/2', display: false } });
    expect(r.tex).toBe('\\frac{1}{2}\\sigma^{2}');
    expect(r.nodes).toEqual([]);
    expect(lastRequest.messages[1].content).toContain('\\sigma^2/2');
  });
  it('source view: raw LaTeX in, raw LaTeX out, with the selection marked in the file', async () => {
    nextReply = '\\textbf{the gain}';
    const r = await ai.rewrite(doc, { instruction: 'bold it', content: [], source: { text: 'the gain $g$ controls the transition to chaos', before: 'weights is $\\sigma^2$, and ', after: '.' } });
    expect(r.tex).toBe('\\textbf{the gain}');
    expect(r.nodes).toEqual([]);
    expect(r.original).toBe('the gain $g$ controls the transition to chaos');
    const user = (lastRequest.messages[1].content as string).replace(/\s+/g, ' ');
    expect(user).toContain('⟦SELECTION⟧the gain $g$ controls the transition to chaos⟦/SELECTION⟧');
    expect(user).toContain('## The selected source to replace');
    expect(user).toContain('goes verbatim into the .tex file');
  });
  it('a follow-up carries the earlier proposal and asks to refine it', async () => {
    nextReply = 'The gain $g$ governs chaos onset.';
    await ai.rewrite(doc, { instruction: 'shorter', content: [par('The gain controls the transition.')], history: [{ instruction: 'crisper', tex: 'The gain $g$ governs the onset of chaos.' }] });
    const user = lastRequest.messages[1].content as string;
    expect(user).toContain('## The user, 1\ncrisper\n\n## Your proposal 1 for this passage');
    expect(user).toContain('The gain $g$ governs the onset of chaos.');
    expect(user).toContain('A new instruction applies to your LAST proposal above');
  });

  it('rejects an empty instruction and reports upstream failures as AiError', async () => {
    await expect(ai.rewrite(doc, { instruction: '  ', content: [] })).rejects.toBeInstanceOf(ai.AiError);
    failNext = true;
    await expect(ai.rewrite(doc, { instruction: 'x', content: [] })).rejects.toBeInstanceOf(ai.AiError);
  });
});

describe('complete', () => {
  it('text: keeps a leading space, returns inline nodes with rendered math', async () => {
    nextReply = 'The Lyapunov exponent of the network is $\\lambda = \\log g$.';
    const r = await ai.complete(doc, { kind: 'text', before: 'The Lyapunov exponent', after: '', ...OWN });
    expect(r.text).toBe(' of the network is $\\lambda = \\log g$.');
    expect(r.nodes[0]).toEqual({ type: 'text', text: ' ' });
    expect(r.nodes.map(n => n.type)).toEqual(['text', 'text', 'math_inline', 'text']);
    const user = lastRequest.messages[1].content as string;
    expect(user).toContain('The Lyapunov exponent⟦CURSOR⟧');
    expect(user).toContain('## Sentence so far (repeat it verbatim, then continue)\nThe Lyapunov exponent');
    expect(user).toContain('\\bW = \\mathbf{W}');
    expect(lastRequest.max_tokens).toBeLessThanOrEqual(200);
  });
  it('text: an echoed cursor marker is dropped', async () => {
    nextReply = '⟦CURSOR⟧ grows with $g$.';
    const r = await ai.complete(doc, { kind: 'text', before: 'The exponent', after: '', ...OWN });
    expect(r.text).toBe(' grows with $g$.');
  });
  it('text: an empty / whitespace reply means no suggestion', async () => {
    nextReply = '   \n';
    const r = await ai.complete(doc, { kind: 'text', before: 'Introduction', after: '', ...OWN });
    expect(r).toEqual({ text: '', nodes: [] });
  });
  it('math: strips delimiters, no nodes', async () => {
    nextReply = '$+ \\sigma^{2} g^{2}$';
    const r = await ai.complete(doc, { kind: 'math', before: '', after: '', formula: '\\lambda = \\log g ⟦CURSOR⟧', paragraph: 'We study the Lyapunov exponent', ...OWN });
    expect(r).toEqual({ text: '+ \\sigma^{2} g^{2}', nodes: [] });
    expect(lastRequest.messages[0].content).toContain('formula');
    expect(lastRequest.messages[1].content).toContain('\\lambda = \\log g ⟦CURSOR⟧');
  });
});

describe('sentenceSoFar / stripOverlap (the reply repeats the sentence up to the cursor)', () => {
  it('extracts the current sentence', () => {
    expect(ai.sentenceSoFar('First sentence. Second one is $x$, and')).toBe('Second one is $x$, and');
    expect(ai.sentenceSoFar('No end yet')).toBe('No end yet');
    expect(ai.sentenceSoFar('Done (really?) Next')).toBe('Next');
  });
  it('drops the repeated sentence and keeps the spacing the reply had', () => {
    expect(ai.stripOverlap('First. Second one is', 'Second one is $x$, and more.')).toBe(' $x$, and more.');
    expect(ai.stripOverlap('in the fea', 'in the feature learning regime')).toBe('ture learning regime');
    expect(ai.stripOverlap('through a kernel.', 'through a kernel. This approach works.')).toBe(' This approach works.');
    expect(ai.stripOverlap('of  stochastic dynamics in the fea', 'of stochastic dynamics in the feature regime')).toBe('ture regime');   // whitespace runs
    expect(ai.stripOverlap('ends with a space ', 'ends with a space and more')).toBe('and more');
    expect(ai.stripOverlap('ends with a space ', 'space and more')).toBe('and more');
  });
  it('a sentence written twice is stripped twice; a reply cut mid-word ends at a word boundary', async () => {
    expect(ai.stripOverlap('Works converge to processes.', 'Works converge to processes. Works converge to processes. This extends it.')).toBe(' This extends it.');
    nextReply = 'The exponent grows with the gain and with the variance of the weights of the netw';
    const r = await ai.complete(doc, { kind: 'text', before: 'The exponent', after: '', ...OWN });
    expect(r.text).toBe(' grows with the gain and with the variance of the weights of the');
  });
  it('infers the space after a sentence end when nothing was repeated, and nothing else', () => {
    expect(ai.stripOverlap('through a kernel.', 'This approach works.')).toBe(' This approach works.');
    expect(ai.stripOverlap('in the fea', 'ture learning regime')).toBe('ture learning regime');
    expect(ai.stripOverlap('in the fea', ' new words')).toBe(' new words');
    expect(ai.stripOverlap('a formula,', '$x$ follows')).toBe(' $x$ follows');
  });
});

describe('model choice', () => {
  it('a client-chosen listed OpenRouter id is used; a malformed one falls back to the default (unlisted ones: ai-server-models.test.ts)', async () => {
    expect(ai.pickModel('google/gemini-3.5-flash-lite', 'x/y')).toBe('google/gemini-3.5-flash-lite');
    expect(ai.pickModel('  anthropic/claude-haiku-4.5 ', 'x/y')).toBe('anthropic/claude-haiku-4.5');
    expect(ai.pickModel('no slash', 'x/y')).toBe('x/y');
    expect(ai.pickModel('bad/../id', 'x/y')).toBe('x/y');
    expect(ai.pickModel(undefined, 'x/y')).toBe('x/y');
    nextReply = 'The exponent grows.';
    await ai.complete(doc, { kind: 'text', before: 'The exponent', after: '', model: 'openrouter:openai/gpt-5.4-nano', user: OWN.user });
    expect(lastRequest.model).toBe('openai/gpt-5.4-nano');
    await ai.rewrite(doc, { instruction: 'x', content: [], model: 'anthropic/claude-haiku-4.5' });
    expect(lastRequest.model).toBe('anthropic/claude-haiku-4.5');
    expect(ai.aiStatus().models.some(m => m.id === 'google/gemini-3.5-flash-lite')).toBe(true);
  });
});

describe('model tuning (reasoning effort, temperature support)', () => {
  it('gpt-5*: no temperature, minimal reasoning; Gemini 3.8 Flash: low effort; others untouched', async () => {
    nextReply = 'Tuned.';
    await ai.rewrite(doc, { instruction: 'x', content: [], model: 'openai/gpt-5.4-nano' });
    expect(lastRequest.temperature).toBeUndefined();
    expect(lastRequest.reasoning).toEqual({ effort: 'minimal' });
    await ai.rewrite(doc, { instruction: 'x', content: [], model: 'google/gemini-3.8-flash' });
    expect(lastRequest.reasoning).toEqual({ effort: 'low' });
    expect(lastRequest.temperature).toBe(0.2);
    await ai.rewrite(doc, { instruction: 'x', content: [] });
    expect(lastRequest.reasoning).toBeUndefined();
    expect(lastRequest.temperature).toBe(0.2);
    expect(ai.tuningFor('openai/gpt-5.6-luna')).toEqual({ match: expect.anything(), reasoning: { effort: 'minimal' }, noTemperature: true });
    expect(ai.tuningFor('google/gemini-3.1-flash-lite')).toBeUndefined();
  });
});

describe('rate limiter', () => {
  it('allows `limit` requests per minute per key', () => {
    expect(ai.allow('k', 2)).toBe(true);
    expect(ai.allow('k', 2)).toBe(true);
    expect(ai.allow('k', 2)).toBe(false);
    expect(ai.allow('other', 2)).toBe(true);
  });
});

describe('handwriting (the math keyboard\'s pen)', () => {
  const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  it('sends the picture and the formula around the cursor to the ink model; readings come back distinct, at most three', async () => {
    nextReply = '{"latex": ["x^{2}", "$x^{2}$", "\\\\[x^2\\\\]", "x^{z}", "y"]}';
    const r = await ai.recognizeInk({ image: PNG, before: 'a+', after: '=1' });
    expect(r).toEqual(['x^{2}', 'x^2', 'x^{z}']);
    expect(lastRequest.model).toBe('google/gemini-3.5-flash-lite');
    expect(lastRequest.temperature).toBe(0);
    const user = lastRequest.messages[1].content;
    expect(user[0].text).toContain('a+⟦INK⟧=1');
    expect(user[1]).toEqual({ type: 'image_url', image_url: { url: PNG } });
    expect(lastRequest.messages[0].content).toBe(ai.INK_PROMPT);
  });
  it('a \\text part asks for plain text', async () => {
    nextReply = '{"latex": ["for all"]}';
    expect(await ai.recognizeInk({ image: PNG, text: true })).toEqual(['for all']);
    expect(lastRequest.messages[1].content[0].text).toContain('\\text{');
  });
  it('handwritten notes (the lasso\'s Convert to text) are read as text, lines and $…$ math kept', async () => {
    nextReply = '```json\n{"text": ["Lasso the ink\\nthen $x^{2}$", "Lasso the ink\\nthen $x^{2}$"]}\n```';
    expect(await ai.recognizeInk({ image: PNG, notes: true })).toEqual(['Lasso the ink\nthen $x^{2}$']);
    expect(lastRequest.messages[0].content).toBe(ai.NOTES_PROMPT);
    expect(ai.parseNotesReply('just words')).toEqual(['just words']);
  });
  it('a spoken comment (the comment pen\'s push to talk) is a WAV sent as input_audio, its stretches at their seconds', async () => {
    const WAV = 'UklGR' + 'A'.repeat(40);
    nextReply = '```json\n{"said": [{"t": 0.4, "text": "Make this  title shorter"}, {"t": 3, "text": "and drop the logo"}, {"t": 5, "text": " "}]}\n```';
    expect(await ai.transcribeSpeech({ audio: WAV, lang: 'en-GB' })).toEqual([{ t: 0.4, text: 'Make this title shorter' }, { t: 3, text: 'and drop the logo' }]);
    expect(lastRequest.messages[0].content).toBe(ai.SPEECH_PROMPT);
    expect(lastRequest.messages[1].content[1]).toEqual({ type: 'input_audio', input_audio: { data: WAV, format: 'wav' } });
    expect(lastRequest.messages[1].content[0].text).toContain('en-GB');
    expect(ai.parseSpeechReply('{"said": []}')).toEqual([]);
    expect(ai.parseSpeechReply('just words')).toEqual([{ t: 0, text: 'just words' }]);
    await expect(ai.transcribeSpeech({ audio: 'data:audio/wav;base64,AAAA' })).rejects.toMatchObject({ status: 400 });
    await expect(ai.transcribeSpeech({ audio: 'UklGR' + 'A'.repeat(ai.SPEECH_MAX_AUDIO) })).rejects.toMatchObject({ status: 413 });
  });
  it('only PNG data URLs, not too large', async () => {
    await expect(ai.recognizeInk({ image: 'https://example.com/x.png' })).rejects.toMatchObject({ status: 400 });
    await expect(ai.recognizeInk({ image: 'data:image/png;base64,' + 'A'.repeat(ai.INK_MAX_IMAGE) })).rejects.toMatchObject({ status: 413 });
  });
  it('bare LaTeX is one reading; nothing legible is none', () => {
    expect(ai.parseInkReply('a+b')).toEqual(['a+b']);
    expect(ai.parseInkReply('```json\n{"latex": ["\\\\frac{a}{b}"]}\n```')).toEqual(['\\frac{a}{b}']);
    expect(ai.parseInkReply('{"latex": []}')).toEqual([]);
    expect(ai.parseInkReply('')).toEqual([]);
  });
});
