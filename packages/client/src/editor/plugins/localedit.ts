/**
 * Plugins whose decorations follow the document's structure — section and list numbers, folds,
 * comment reactions, the ¶ of tracked breaks, the macro definitions formulas see — walked the whole
 * document again on every change, a keystroke too (a few ms each in a 680-paragraph paper; the
 * numbers alone 32 ms). Nearly every keystroke changes the inside of one paragraph and nothing
 * these plugins read: they map what they had over such a transaction instead.
 */
import type { Transaction } from 'prosemirror-state';
import type { Node as PMNode } from 'prosemirror-model';
import { AddMarkStep, RemoveMarkStep, ReplaceAroundStep, ReplaceStep } from 'prosemirror-transform';

/** the top-level paragraph that holds from…to, if the range lies inside one */
function paragraphAround(doc: PMNode, from: number, to: number): PMNode | null {
  const $a = doc.resolve(from), $b = doc.resolve(to);
  if ($a.depth < 1 || $b.depth < 1 || $a.index(0) !== $b.index(0)) return null;
  const par = doc.child($a.index(0));
  return par.type.name === 'paragraph' ? par : null;
}

/**
 * Whether a transaction changed only the inside of top-level paragraphs: every range a replacement
 * changed lies within one top-level paragraph, before and after the step, and `same(before, after)`
 * holds for that paragraph (as the plugin asking sees it: its layout, the insets in it …). Mark
 * changes count as inside; any other step (an attribute set on its own) as structure.
 */
export function onlyWithinParagraphs(tr: Transaction, same: (before: PMNode, after: PMNode) => boolean): boolean {
  for (let i = 0; i < tr.steps.length; i++) {
    const step = tr.steps[i];
    if (step instanceof AddMarkStep || step instanceof RemoveMarkStep) continue;
    if (!(step instanceof ReplaceStep || step instanceof ReplaceAroundStep)) return false;
    const before = tr.docs[i], after = i + 1 < tr.steps.length ? tr.docs[i + 1] : tr.doc;
    let inside = true;
    step.getMap().forEach((os, oe, ns, ne) => {
      if (!inside) return;
      const a = paragraphAround(before, os, oe), b = paragraphAround(after, ns, ne);
      inside = !!a && !!b && same(a, b);
    });
    if (!inside) return false;
  }
  return true;
}

/** the descendants of a node that `pick` picks (not looking inside those) */
export function nodesIn(node: PMNode, pick: (n: PMNode) => boolean): PMNode[] {
  const out: PMNode[] = [];
  node.descendants(n => { if (pick(n)) { out.push(n); return false; } return true; });
  return out;
}

/** the same nodes, in the same order (ProseMirror shares the nodes a change did not touch) */
export function sameNodes(a: readonly PMNode[], b: readonly PMNode[]): boolean {
  return a.length === b.length && a.every((n, i) => n === b[i]);
}
