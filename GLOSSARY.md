# dsh-airp

Native DSH single-character AIRP plugin with portable character cards, worldbooks, presets, variables, and story illustration generation.

## Language

### Conversation & Content

**Candidate**:
One saved version of an assistant reply on a message, holding its text, variable state, and attached **Illustration Slots**.
_Avoid_: Swipe, reply version, variant

**Illustration Slot**:
A planned or active picture anchor attached to a **Candidate** at a specific paragraph position, owning its prompt and one or more **Image Renders**.
_Avoid_: Image tag, card slot, media item

**Image Render**:
A single generated image file produced for an **Illustration Slot**, stored once on disk and referenced by ID from one or more **Candidates**.
_Avoid_: Image version, picture copy, attachment

### Character & Reference Assets

**Appearance Library**:
The three-layer source of truth for character visual traits and outfits—combining **Global Appearances**, **Session Baselines**, and **Floor Deltas**—replayed in floor order so visual changes follow story chronology.
_Avoid_: Character tags, char library

**Global Appearance**:
A manually maintained, frozen character appearance profile shared across all sessions; automated planning never modifies it.
_Avoid_: Global char, master profile

**Session Baseline**:
Manual character appearance overrides or additions scoped to a single session and inherited on branch.
_Avoid_: Chat metadata, local override

**Floor Delta**:
An automated appearance creation or update recorded on a specific **Candidate** when a named character debuts, changes permanently, or changes outfit.
_Avoid_: Char changes, appearance diff

**Reference Image**:
A user-uploaded visual reference stored in the global reference library and linked to one or more character appearance entries for image-model conditioning or visual appearance extraction.
_Avoid_: Vibe image, ref attachment

### Generation & Channels

**Image Channel**:
A configured image-generation endpoint and protocol adapter (NovelAI, ComfyUI, OpenAI Images, or Gemini) paired with its credentials and concurrency rules.
_Avoid_: Backend, provider config

**Image Plan**:
A reusable parameter preset for an **Image Channel** (model, resolution, sampler, artist style, workflow, or vibes) bound to a default **Image Prompt Preset**.
_Avoid_: Workflow config, style preset

**Image Prompt Preset**:
An editable, ordered list of prompt blocks and context slots used to instruct the planning model how to choose scenes and write image prompts.
_Avoid_: Planner prompt, rule worldbook
