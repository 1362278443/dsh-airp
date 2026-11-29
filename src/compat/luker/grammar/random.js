// SPDX-License-Identifier: AGPL-3.0-only
// Deterministic evaluation cursor; seedrandom state is independent per fork.
import seedrandom from 'seedrandom';
export function seededCursor(seed, state = undefined) {
    const rng = seedrandom(seed, { state: state ?? true });
    return { random: () => rng(), clone: () => seededCursor('', rng.state()) };
}
export function replayCursor(source, values = [], position = 0) {
    return {
        random() { if (position === values.length) values.push(source()); return values[position++]; },
        clone() { return replayCursor(source, values, position); },
    };
}
