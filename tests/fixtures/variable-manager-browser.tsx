import React, { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import { createRoot } from 'react-dom/client';
import { Controller } from '../../src/client/core/controller.js';
import { SessionVariables } from '../../src/client/session/SessionVariables.js';
import { styles } from '../../src/client/styles.js';
const controller = new Controller(async id => id, async () => {}, () => false);
function App() {
 const state = useSyncExternalStore(controller.subscribe, controller.snapshot), [mounted, setMounted] = useState(true);
 const edit = useCallback((value: unknown) => { Object.assign(window, { editState: value }); }, []);
 useEffect(() => { void controller.select(location.hash.slice(1)); }, []);
 Object.assign(window, { controller, mount: () => setMounted(true), unmount: () => setMounted(false), running: (running: boolean) => controller.update({ running }), ready: !!state.current });
 return <><style>{styles}</style><main data-airp style={{ maxWidth: 880, margin: '24px auto', padding: 16 }}><h2>剧情变量</h2>{mounted && <SessionVariables state={state} controller={controller} onEditState={edit} />}</main></>;
}
createRoot(document.getElementById('root')!).render(<App />);
