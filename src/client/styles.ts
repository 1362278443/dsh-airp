import { tokensStyles } from './ui/tokens-styles.js';
import { baseStyles } from './ui/base-styles.js';
import { pageLayoutStyles } from './ui/page-layout-styles.js';
import { characterEditorStyles } from './characters/character-editor-styles.js';
import { presetEditorStyles } from './resources/preset/preset-editor-styles.js';
import { regexManagerStyles } from './regex/regex-manager-styles.js';
import { messageActionStyles } from './chat/message-action-styles.js';
import { sessionPanelStyles } from './session/session-panel-styles.js';
import { variableStyles } from './session/session-variable-styles.js';
import { recordStyles } from './session/session-record-styles.js';
import { statusBarStyles } from './session/status-bar-styles.js';
import { sessionResourceStyles } from './session/session-resource-styles.js';
import { imageStyles } from './images/image-styles.js';
import { scrollStyles } from './ui/scroll-styles.js';

export const styles = [
  tokensStyles,
  baseStyles,
  variableStyles,
  recordStyles,
  sessionPanelStyles,
  messageActionStyles,
  presetEditorStyles,
  regexManagerStyles,
  statusBarStyles,
  sessionResourceStyles,
  pageLayoutStyles,
  characterEditorStyles,
  imageStyles,
  scrollStyles,
].join('\n');
