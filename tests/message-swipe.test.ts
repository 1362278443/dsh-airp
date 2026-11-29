import test from 'node:test';
import assert from 'node:assert/strict';
import { messageSwipeAbandoned, messageSwipeDirection } from '../src/client/chat/message-swipe.js';

const gesture = { deltaX: -80, deltaY: 8, selected: false, interactive: false, variantIndex: 1, variantCount: 3 };
test('horizontal gestures choose adjacent existing candidates without wrapping', () => {
 assert.equal(messageSwipeDirection(gesture), 1);
 assert.equal(messageSwipeDirection({ ...gesture, deltaX: 80 }), -1);
 assert.equal(messageSwipeDirection({ ...gesture, variantIndex: 2 }), null);
 assert.equal(messageSwipeDirection({ ...gesture, deltaX: 80, variantIndex: 0 }), null);
 assert.equal(messageSwipeDirection({ ...gesture, variantCount: 1, variantIndex: 0 }), null);
});
test('scrolling, short motion, selection and interactive children never switch candidates', () => {
 for (const input of [
  { ...gesture, deltaX: -20, deltaY: 0 },
  { ...gesture, deltaY: 100 },
  { ...gesture, deltaX: -60, deltaY: 45 },
  { ...gesture, selected: true },
  { ...gesture, interactive: true },
 ]) assert.equal(messageSwipeDirection(input), null);
});
test('a vertical start or selection abandons the entire gesture rather than only its current segment', () => {
 assert.equal(messageSwipeAbandoned({ deltaX: -5, deltaY: 24, selected: false, interactive: false }), true);
 assert.equal(messageSwipeAbandoned({ deltaX: -60, deltaY: 3, selected: true, interactive: false }), true);
 assert.equal(messageSwipeAbandoned({ deltaX: -60, deltaY: 3, selected: false, interactive: true }), true);
 assert.equal(messageSwipeAbandoned({ deltaX: -4, deltaY: 3, selected: false, interactive: false }), false);
 assert.equal(messageSwipeAbandoned({ deltaX: -60, deltaY: 8, selected: false, interactive: false }), false);
});
