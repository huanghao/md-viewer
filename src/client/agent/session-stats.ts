import { fmtDuration, fmtTokens } from './format';
import type { AgentRun } from '../api/agent';

export function sessionStats(history: AgentRun[]): string {
  const runs = history.filter((run) => run.source !== 'local');
  if (runs.length === 0) return '';
  const totalTokens = runs.reduce((sum, r) => sum + (r.usage.inputTokens || 0) + (r.usage.outputTokens || 0), 0);
  const first = runs[0].startedAt;
  const last = runs[runs.length - 1].finishedAt || runs[runs.length - 1].startedAt;
  return [`${runs.length} 次运行`, `跨度 ${fmtDuration(last - first)}`, totalTokens ? fmtTokens(totalTokens) : ''].filter(Boolean).join(' · ');
}
