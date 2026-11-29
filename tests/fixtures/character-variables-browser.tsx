import React, { useCallback, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { CharacterEditor } from '../../src/client/characters/CharacterEditor.js';
import { styles } from '../../src/client/styles.js';
import type { Asset } from '../../src/shared/core/model.js';
function App() {
 const [asset, setAsset] = useState<Asset>(), [open, setOpen] = useState(true), [version, setVersion] = useState(0);
 useEffect(() => { void fetch('/fixture').then(r => r.json()).then(setAsset); }, []);
 const reopen = useCallback(() => { setVersion(v => v + 1); setOpen(true); }, []);
 const openCard = useCallback((next: Asset) => { setAsset(next); setVersion(v => v + 1); setOpen(true); }, []);
 const saved = useCallback(async () => { const next = await fetch('/fixture').then(r => r.json()); setAsset(next); }, []);
 useEffect(() => { Object.assign(window, { reopen, openCard, saved }); }, [reopen, openCard, saved]);
 return <><style>{styles}</style>{asset && open && <CharacterEditor key={version} asset={asset} close={() => setOpen(false)} saved={saved} />}</>;
}
createRoot(document.getElementById('root')!).render(<App />);
