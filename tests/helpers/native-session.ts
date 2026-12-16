import { Context } from '@deepseek-ai/cordis';
import { checkSessionLog, type SessionEvent, type SessionHeader, type SessionId } from '@deepseek-ai/dsh-session';
import { ArraySessionData } from '@deepseek-ai/dsh-session-data';
import { Session } from '@deepseek-ai/dsh-session-store';
import { MemorySessionDataService } from '@deepseek-ai/dsh-agent-loop-testkit';

const dataContext = new Context();
const dataService = new MemorySessionDataService(dataContext);

/** Construct a detached native Session for reading a projected event log. */
export function testSession(id: SessionId, seed?: readonly SessionEvent[], header?: SessionHeader): Session {
  const log = checkSessionLog(id, header, seed, undefined, 'snapshot');
  return Session.fromData(new ArraySessionData(log, dataService), { mode: 'create' });
}
