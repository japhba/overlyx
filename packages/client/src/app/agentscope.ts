/**
 * What a new Agent panel thread reads ("Reads", AgentPanel.tsx): the last choice made in the same kind
 * of project, else the default of that kind. In a project whose threads others read (the thread list's
 * `shared`, server access.ts agentThreadsShared) a thread over all one's projects would be a private
 * placeholder to them (agent.ts privateThread), so there the default is this project only; elsewhere
 * all one's projects. The two kinds remember their choices apart: "All my projects" chosen in a project
 * of one's own does not carry into a shared one, and a deliberate choice in a shared project holds for
 * its next threads. An open thread shows and changes its own scope.
 */
import type { AgentScope } from '../api';

/** where the last choice for new threads in this kind of project is kept (localStorage) */
export const scopeKey = (shared: boolean) => (shared ? 'ol.agent.scope.shared' : 'ol.agent.scope');

/** a new thread's scope from the choice remembered for this kind of project (`null`: none yet) */
export function newThreadScope(shared: boolean, remembered: string | null): AgentScope {
  return remembered === 'project' || remembered === 'all' ? remembered : shared ? 'project' : 'all';
}
