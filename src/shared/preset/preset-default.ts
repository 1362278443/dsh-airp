import type { JsonObject } from '../core/model.js';
const markers = [
  'dialogueExamples',
  'chatHistory',
  'worldInfoAfter',
  'worldInfoBefore',
  'charDescription',
  'charPersonality',
  'scenario',
  'personaDescription',
];
const defaultOrder = [
  'main',
  'worldInfoBefore',
  'personaDescription',
  'charDescription',
  'charPersonality',
  'scenario',
  'enhanceDefinitions',
  'nsfw',
  'worldInfoAfter',
  'dialogueExamples',
  'chatHistory',
  'jailbreak',
];
export const DEFAULT_PRESET: JsonObject = {
  names_behavior: 0,
  send_if_empty: '',
  new_chat_prompt: '[Start a new Chat]',
  new_group_chat_prompt: '[Start a new group chat. Group members: {{group}}]',
  new_example_chat_prompt: '[Example Chat]',
  wi_format: '{0}',
  scenario_format: '{{scenario}}',
  personality_format: '{{personality}}',
  group_nudge_prompt: '[Write the next reply only as {{char}}.]',
  prompts: [
    {
      name: 'Main Prompt',
      system_prompt: true,
      role: 'system',
      content: "Write {{char}}'s next reply in a fictional chat between {{char}} and {{user}}.",
      identifier: 'main',
    },
    { name: 'Auxiliary Prompt', system_prompt: true, role: 'system', content: '', identifier: 'nsfw' },
    { name: 'Post-History Instructions', system_prompt: true, role: 'system', content: '', identifier: 'jailbreak' },
    {
      name: 'Enhance Definitions',
      identifier: 'enhanceDefinitions',
      role: 'system',
      system_prompt: true,
      marker: false,
      content:
        "If you have more knowledge of {{char}}, add to the character's lore and personality to enhance them but keep the Character Sheet's definitions absolute.",
    },
    ...markers.map(identifier => ({ identifier, name: identifier, system_prompt: true, marker: true })),
  ],
  prompt_order: [100000, 100001].map(character_id => ({
    character_id,
    order: defaultOrder
      .filter(identifier => character_id === 100001 || identifier !== 'personaDescription')
      .map(identifier => ({ identifier, enabled: identifier !== 'enhanceDefinitions' })),
  })),
  squash_system_messages: false,
};
