/**
 * The computer-use action space.
 *
 * This is the one that is actually hard. The model receives a screenshot and
 * nothing else — no element ids, no serialised DOM, no list of what is on
 * screen — and has to answer with coordinates. Finding the star icon is the
 * task, not a step that has been done for it.
 *
 * The semantic space in `actions.ts` is deliberately kept alongside it as a
 * separate mode rather than deleted. `star(id)` measures whether a model can
 * decide what to do; `click(x, y)` measures whether it can also find where to
 * do it. Running the same task under both, graded by the same golden state, is
 * the only way to say which of the two a failure came from.
 */

import type { Param, ToolSchema } from "./catalog.ts";

export type ComputerActionName =
  | "click"
  | "double_click"
  | "type"
  | "key"
  | "scroll"
  | "wait"
  | "finish";

export interface ComputerAction {
  name: string;
  args: Record<string, unknown>;
}

/** The coordinate convention a model's numbers turned out to be in. */
export const CONVENTIONS = ["pixels", "grid1000", "grid999", "fraction", "resized"] as const;
export type Convention = (typeof CONVENTIONS)[number];

/** How a Qwen-style image processor resizes a screenshot before the model sees it. */
export interface Resize {
  factor: number;
  minPixels: number;
  maxPixels: number;
}

/**
 * The limits the Qwen2.5-VL processor ships with. UI-TARS 1.5, OpenCUA and
 * Fara-7B set others, but every one of them gives the same 1176x728 for the
 * 1180x720 screenshot used here, because that size is inside all their limits.
 */
export const QWEN25_RESIZE: Resize = { factor: 28, minPixels: 3136, maxPixels: 12845056 };

/** Python's `round`: an exact half goes to the even neighbour. */
function roundHalfEven(value: number): number {
  const floor = Math.floor(value);
  const rest = value - floor;
  if (rest !== 0.5) return rest < 0.5 ? floor : floor + 1;
  return floor % 2 === 0 ? floor : floor + 1;
}

/**
 * The size a Qwen-style processor resizes an image to: `smart_resize` from
 * `qwen_vl_utils`, by way of polyact.
 *
 * `Math.round` is wrong here. It sends an exact half up where the reference
 * sends it to the even neighbour, so a 70 pixel side becomes 84 instead of 56.
 */
export function smartResize(
  width: number,
  height: number,
  { factor, minPixels, maxPixels }: Resize = QWEN25_RESIZE,
): { width: number; height: number } {
  let w = Math.max(factor, roundHalfEven(width / factor) * factor);
  let h = Math.max(factor, roundHalfEven(height / factor) * factor);
  if (w * h > maxPixels) {
    const beta = Math.sqrt((width * height) / maxPixels);
    w = Math.floor(width / beta / factor) * factor;
    h = Math.floor(height / beta / factor) * factor;
  } else if (w * h < minPixels) {
    const beta = Math.sqrt(minPixels / (width * height));
    w = Math.ceil((width * beta) / factor) * factor;
    h = Math.ceil((height * beta) / factor) * factor;
  }
  return { width: w, height: h };
}

export interface Viewport {
  /** CSS pixels of the environment itself. */
  width: number;
  height: number;
  /** Pixels of the screenshot the model was shown. */
  imageWidth: number;
  imageHeight: number;
}

export interface Resolved {
  /** CSS pixels inside the environment, ready to hit-test. */
  x: number;
  y: number;
  convention: Convention;
  /** Exactly what the model said, before any conversion. */
  raw: { x: number; y: number };
  /** True when the point falls outside the screen the model was shown. */
  outOfBounds: boolean;
  /**
   * True when the numbers are equally legal in more than one convention, so
   * the one above was picked by a rule rather than established by evidence.
   *
   * This is the case the per-point rules cannot decide, and it is most of the
   * screen. The 0-1000 grid sits *inside* the pixel range of a 1180x720 image,
   * so "500, 400" is a valid pixel pair and a valid grid pair, and the only
   * signal separating them is what is actually underneath each reading.
   */
  ambiguous: boolean;
  /**
   * True when the numbers themselves settle the question: every other reading
   * puts the point off the screen, so only this one can be what was meant.
   *
   * Distinct from "not ambiguous". `(0, 0)` is not ambiguous either — both
   * readings land on the same pixel — and it tells you nothing about which
   * space the model is answering in. A y of 843 on a 720-tall screen tells you
   * everything: no model aiming in pixels emits it.
   */
  decisive: boolean;
  /**
   * Where the same numbers would land under the other reading, in CSS pixels,
   * or null when there is no other reading.
   */
  alternate: { x: number; y: number; convention: Convention } | null;
}

/**
 * What a model family answers in, according to the provider that built it.
 *
 * This is the same knowledge polyact carries for Python — its `CoordinateSpace`
 * is named here as `PIXEL` = `pixels`, `NORMALIZED_1000` = `grid1000`,
 * `NORMALIZED_999` = `grid999`, `NORMALIZED_1` = `fraction` and `RESIZED_PIXEL`
 * = `resized`. Two languages, one set of rules, because the runner that drives
 * a browser here is TypeScript and polyact is the Python library.
 *
 * From the providers, not from folklore:
 *
 *   Gemini computer use returns coordinates on a 0-1000 grid and documents the
 *   conversion as `(value / 1000) * dimension`.
 *
 *   Claude's computer use tool returns "the pixel space of the full-display
 *   screenshots you return, with the origin at the top left", and the current
 *   toolset rejects display_width_px entirely because of it.
 *
 *   Qwen changed its answer between versions. Qwen3-VL uses a 0-1000 grid.
 *   Qwen2.5-VL answers in the pixels of the image after its own processor has
 *   resized it, and so do the models trained from it: UI-TARS 1.5, OpenCUA and
 *   Fara-7B. UI-TARS 1.0 came from Qwen2-VL and uses the grid. So a family name
 *   is not enough, and a Qwen or UI-TARS version not listed declares nothing.
 *
 * A declaration is a strong prior and nothing more. It is applied on the first
 * turn, before any coordinate exists to inspect, and any coordinate that can
 * only be read one way overrides it — a model that follows the prompt instead
 * of its training is answering in the space it says it is, whatever its family
 * usually does.
 */
const DECLARED: ReadonlyArray<{ match: RegExp; convention: Convention }> = [
  // `gemini`, not `google/`. The vendor prefix captured every Google model
  // including Gemma, which is a different lineage with nothing published about
  // its coordinate space — and a wrong prior is applied on turn one, where a
  // missing one is not applied at all. Strictly narrower, so Gemini's answer,
  // which every published run was recorded under, is unchanged.
  { match: /gemini/i, convention: "grid1000" },
  { match: /qwen-?2\.5-vl|ui-tars-1\.5|opencua|fara-7b/i, convention: "resized" },
  { match: /qwen-?3-vl|ui-tars-(2b|7b|72b)|internvl/i, convention: "grid1000" },
  { match: /mai-ui/i, convention: "grid999" },
  { match: /aguvis/i, convention: "fraction" },
  { match: /(^|\/)anthropic\/|claude/i, convention: "pixels" },
  { match: /(^|\/)openai\/|gpt-|\bo[34]\b/i, convention: "pixels" },
];

/**
 * The convention a model is expected to answer in, or null when nothing is
 * known about it.
 *
 * Keyed on the model that actually served the reply rather than the one that
 * was asked for: `openrouter/free` is a router, and which model answered is
 * only knowable after it has.
 */
export function declaredConvention(modelId: string | undefined): Convention | null {
  if (!modelId) return null;
  return DECLARED.find((entry) => entry.match.test(modelId))?.convention ?? null;
}

/**
 * Work out what coordinate space a model answered in, and convert to CSS pixels.
 *
 * Providers disagree about this and none of them announce it. Anthropic's
 * computer-use models answer in the pixels of the image they were given.
 * Several open grounding models were trained on a 0-1000 grid regardless of
 * image size. A few answer in fractions of the screen. Rejecting two of those
 * three as malformed would report a grounding model as broken when it was
 * merely speaking a different dialect, so the harness reads the dialect off the
 * numbers and records which one it decided on — a guess that is written down is
 * reviewable; a guess that is silent is not.
 *
 * The rules, in order:
 *   fraction  both values sit in [0, 1] and at least one is not a whole number
 *   grid1000  a value overshoots the image but both stay within 1000
 *   pixels    anything else, which is also the documented contract
 *
 * `grid999` and `resized` are never inferred. Their numbers look like grid1000
 * and pixels to within a few pixels, so only a declaration can name them.
 *
 * (0, 0) and (1, 1) are whole numbers, so they stay pixels. A model aiming at
 * the very corner of the screen means the corner, not the whole screen.
 */
export function resolvePoint(
  rawX: number,
  rawY: number,
  viewport: Viewport,
  /**
   * A convention already established for this run, which overrides the rules.
   *
   * The per-point rules below cannot settle the common case, so the runner
   * settles it once from evidence — it hit-tests both readings against the live
   * page and keeps whichever one lands on a control — and then pins the answer
   * here for the rest of the run. A convention is a property of the model, not
   * of the individual number, and re-guessing it every turn is how one run ends
   * up half in one space and half in the other.
   */
  assume?: Convention,
  /** Only read for `resized`: the limits of the model's own image processor. */
  resize: Resize = QWEN25_RESIZE,
): Resolved {
  const raw = { x: rawX, y: rawY };
  const { imageWidth: iw, imageHeight: ih, width, height } = viewport;

  const toCss = (imageX: number, imageY: number) => ({
    // The screenshot may be captured at a fraction of the real viewport, so
    // image pixels are not CSS pixels. Getting this backwards puts every click
    // in the top-left quarter of the screen and looks exactly like a model that
    // cannot aim.
    x: (imageX / iw) * width,
    y: (imageY / ih) * height,
  });

  const inImage = (imageX: number, imageY: number) =>
    imageX >= 0 && imageY >= 0 && imageX <= iw && imageY <= ih;

  const reading = (convention: Convention) => {
    if (convention === "fraction") return { convention, imageX: rawX * iw, imageY: rawY * ih };
    if (convention === "grid1000") {
      return { convention, imageX: (rawX / 1000) * iw, imageY: (rawY / 1000) * ih };
    }
    if (convention === "grid999") {
      return { convention, imageX: (rawX / 999) * iw, imageY: (rawY / 999) * ih };
    }
    if (convention === "resized") {
      const seen = smartResize(iw, ih, resize);
      return {
        convention,
        imageX: (rawX / seen.width) * iw,
        imageY: (rawY / seen.height) * ih,
      };
    }
    return { convention, imageX: rawX, imageY: rawY };
  };

  const inUnitRange = rawX >= 0 && rawX <= 1 && rawY >= 0 && rawY <= 1;
  const hasFraction = !Number.isInteger(rawX) || !Number.isInteger(rawY);

  /*
   * The rules, in order, when nothing has been established yet:
   *   fraction  both values sit in [0, 1] and at least one is not a whole number
   *   grid1000  a value overshoots the image but both stay within 1000
   *   pixels    anything else, which is also the documented contract
   *
   * (0, 0) and (1, 1) are whole numbers, so they stay pixels. A model aiming at
   * the very corner of the screen means the corner, not the whole screen.
   */
  let convention: Convention;
  if (assume) convention = assume;
  else if (inUnitRange && hasFraction) convention = "fraction";
  else if ((rawX > iw || rawY > ih) && rawX <= 1000 && rawY <= 1000) convention = "grid1000";
  else convention = "pixels";

  const chosen = reading(convention);

  /*
   * Which other readings these same numbers would also satisfy.
   *
   * Only counted when the alternative lands on the screen: a reading that falls
   * off the image is not a competing interpretation, it is a wrong one. And
   * only reported when nothing has been established yet — once the run knows
   * what the model speaks, there is no ambiguity left to report.
   */
  const others = (["pixels", "grid1000", "fraction"] as const)
    .filter((name) => name !== convention)
    .map(reading)
    .filter((other) => inImage(other.imageX, other.imageY))
    .filter((other) => Math.abs(other.imageX - chosen.imageX) > 1 || Math.abs(other.imageY - chosen.imageY) > 1);

  // A fraction reading is only plausible when the numbers are actually in
  // [0, 1]; otherwise it is arithmetic, not an interpretation. And once the
  // numbers ARE fractional, nothing competes with it: no model aims at pixel
  // (0.25, 0.5), so offering the top-left corner as a rival reading would make
  // every fraction look undecided.
  const plausible =
    convention === "fraction"
      ? []
      : others.filter((other) => other.convention !== "fraction" || inUnitRange);

  /*
   * Whether the numbers rule the alternatives out, rather than merely differing
   * from them.
   *
   * A reading is decisive when some other convention was considered and put the
   * point off the screen — that is the numbers themselves saying which space
   * they are in. `(0, 0)` is not decisive: the alternatives were dropped for
   * landing on the same pixel, which is agreement, not evidence.
   */
  const ruledOut = (["pixels", "grid1000", "fraction"] as const)
    .filter((name) => name !== convention)
    .filter((name) => name !== "fraction" || inUnitRange)
    .map(reading)
    .some((other) => !inImage(other.imageX, other.imageY));

  return {
    ...toCss(chosen.imageX, chosen.imageY),
    convention,
    raw,
    outOfBounds: !inImage(chosen.imageX, chosen.imageY),
    // Both gated on `assume`: once the space is settled there is no competing
    // reading left to weigh, and offering one invites a caller to re-decide
    // something the run already decided from evidence.
    ambiguous: !assume && plausible.length > 0,
    decisive: !assume && plausible.length === 0 && ruledOut,
    alternate:
      !assume && plausible.length
        ? { ...toCss(plausible[0].imageX, plausible[0].imageY), convention: plausible[0].convention }
        : null,
  };
}

/**
 * Whether a coordinate on its own settles the space, overriding what is pinned.
 *
 * `alone` is the numbers read with nothing assumed, `read` the same numbers
 * under the convention in use, and `pinned` that convention or null.
 *
 * Being decisive is not enough once something is pinned. Qwen2.5-VL sees this
 * 1180x720 screen as 1176x728, so y = 725 is an ordinary answer near the bottom
 * edge. Read with nothing assumed it can only be the 0-1000 grid, and taking
 * that as proof would move every later click. So the pinned reading has to have
 * failed first, by landing off the screen, and the new one has to land on it: a
 * number that is off the screen in every space is a bad number, not evidence.
 */
export function settles(alone: Resolved, read: Resolved, pinned: Convention | null): boolean {
  if (!alone.decisive || alone.outOfBounds || alone.convention === pinned) return false;
  return pinned === null || read.outOfBounds;
}

const CONVENTION_NOTE: Record<Convention, string> = {
  pixels: "px",
  grid1000: "0-1000 grid",
  grid999: "0-999 grid",
  fraction: "fraction",
  resized: "px of the resized image",
};

/** Human-readable note for the timeline, so the conversion is visible, not implied. */
export function describeResolution(resolved: Resolved): string {
  const { raw, x, y, convention } = resolved;
  const at = `(${Math.round(x)}, ${Math.round(y)})`;
  if (convention === "pixels" && raw.x === Math.round(x) && raw.y === Math.round(y)) {
    return `${at} px`;
  }
  return `(${raw.x}, ${raw.y}) ${CONVENTION_NOTE[convention]} → ${at} px`;
}

/**
 * A point, in whichever shape the provider that produced it used.
 *
 * This exists because of a real run. Claude Sonnet 5 was handed a schema
 * declaring `x: number, y: number` and answered `{"x": "349, 85"}` — the pair
 * squeezed into one field as a string — was refused, told it needed x and y,
 * could see that it *had* sent x, and re-sent the identical call until its turn
 * budget ran out. It was then scored as having failed the task.
 *
 * Anthropic's computer tool has no named x and y. It emits
 * `{"action": "left_click", "coordinate": [412, 233]}`, and polyact's Anthropic
 * parser opens by saying so. Offering only x and y asks that family to answer
 * in a dialect it was never trained in.
 *
 * Refusing the string was the wrong instinct too, and this is the same argument
 * polyact is built on: providers disagree about how to spell a point, their
 * disagreements do not raise, and normalising them is the job. A coordinate
 * field carrying exactly two numbers has one reading. Declining to take it
 * scores a model down for punctuation.
 *
 *   { x: 349, y: 85 }              named, the schema's own shape
 *   { coordinate: [412, 233] }     Anthropic Messages
 *   { coordinates | point: [...] } open checkpoints via OpenRouter
 *   { x: "349, 85" }               the pair in one field, however punctuated
 *
 * What stays refused is ambiguity, because guessing there would be inventing an
 * intent rather than reading one: `"1, 2, 3"` names no pair, and a lone number
 * is not a point.
 *
 * `normalised` is returned rather than swallowed. The run record shows what the
 * model sent and what it was read as, so a reader can disagree with the reading.
 * A harness that quietly rewrites model output is not one whose numbers anybody
 * can check.
 */
const PAIR_KEYS = ["coordinate", "coordinates", "point", "start_coordinate"] as const;
const NUMBER = /-?\d+(?:\.\d+)?/g;

/** One number, from a number or a string holding exactly one. */
function asNumber(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value !== "string") return null;
  const found = value.match(NUMBER);
  return found?.length === 1 ? Number(found[0]) : null;
}

/** A pair, from an array of two or a string holding exactly two. */
function asPoint(value: unknown): { x: number; y: number } | null {
  if (Array.isArray(value)) {
    if (value.length !== 2) return null;
    const [a, b] = value.map(asNumber);
    return a !== null && b !== null ? { x: a, y: b } : null;
  }
  if (typeof value !== "string") return null;
  const found = value.match(NUMBER);
  return found?.length === 2 ? { x: Number(found[0]), y: Number(found[1]) } : null;
}

export interface ReadPoint {
  x: number;
  y: number;
  /** How it was spelled, when that was not the schema's own `x` and `y`. */
  normalised?: string;
}

export function readPoint(args: Record<string, unknown> | undefined): ReadPoint | null {
  const source = args ?? {};

  // The schema's own shape first: a model that supplied x and y meant them.
  const x = asNumber(source.x);
  const y = asNumber(source.y);
  if (x !== null && y !== null) {
    const clean = typeof source.x === "number" && typeof source.y === "number";
    return clean ? { x, y } : { x, y, normalised: "x and y arrived as strings" };
  }

  // A single field carrying the whole pair.
  const inX = asPoint(source.x);
  if (inX) return { ...inX, normalised: `x carried the pair: ${JSON.stringify(source.x)}` };

  for (const key of PAIR_KEYS) {
    const pair = asPoint(source[key]);
    if (pair) return { ...pair, normalised: `${key}: ${JSON.stringify(source[key])}` };
  }

  return null;
}

export const COMPUTER_ACTIONS: ReadonlyArray<{
  name: ComputerActionName;
  params: readonly Param[];
  effect: string;
}> = [
  {
    name: "click",
    params: [
      { name: "x", type: "number", description: "Pixels from the left edge of the screenshot." },
      { name: "y", type: "number", description: "Pixels from the top edge of the screenshot." },
    ],
    effect: "Presses the left mouse button at that point.",
  },
  {
    name: "double_click",
    params: [
      { name: "x", type: "number", description: "Pixels from the left edge of the screenshot." },
      { name: "y", type: "number", description: "Pixels from the top edge of the screenshot." },
    ],
    effect: "Two clicks in quick succession.",
  },
  {
    name: "type",
    params: [{ name: "text", type: "string", description: "Text to type into whatever has focus." }],
    effect: "Types into whatever currently has focus. Click a field first.",
  },
  {
    name: "key",
    params: [
      {
        name: "name",
        type: "string",
        description: "Which key to press.",
        enum: ["Enter", "Tab", "Escape", "Backspace"],
      },
    ],
    effect: "Presses one key.",
  },
  {
    name: "scroll",
    params: [
      { name: "x", type: "number", description: "Pixels from the left edge of the screenshot." },
      { name: "y", type: "number", description: "Pixels from the top edge of the screenshot." },
      { name: "dy", type: "number", description: "How far to scroll. Positive is downwards." },
    ],
    effect: "Scrolls the pane under that point.",
  },
  { name: "wait", params: [], effect: "Does nothing for a moment, then re-photographs." },
  { name: "finish", params: [], effect: "Ends the run. The agent is claiming it is done." },
];

/**
 * The computer-use action space as JSON Schema.
 *
 * Anthropic, OpenAI and Google each ship a native computer-use tool with its
 * own action vocabulary. None of them is reachable through OpenRouter, whose
 * surface is the standard chat-completions API with ordinary function calling —
 * so a harness that goes through OpenRouter has to declare its own vocabulary.
 * Declaring it as *tools* rather than as prose in the system prompt is the part
 * that was wrong: the model is trained to emit a structured call, the provider
 * validates the arguments against the schema, and the whole class of "the reply
 * was cut off mid-object" stops existing.
 *
 * That this is a declared vocabulary rather than a provider-native computer-use
 * tool is a real limitation, and it is written down in the README rather than
 * implied away.
 */
export function computerToolSchemas(): ToolSchema[] {
  return COMPUTER_ACTIONS.map((action) => {
    const properties: ToolSchema["function"]["parameters"]["properties"] = {};
    const required: string[] = [];

    for (const param of action.params) {
      properties[param.name] = {
        type: param.type,
        description: param.description,
        ...(param.enum ? { enum: [...param.enum] } : {}),
      };
      if (!param.optional) required.push(param.name);
    }

    return {
      type: "function",
      function: {
        name: action.name,
        description: action.effect,
        parameters: { type: "object", properties, required, additionalProperties: false },
      },
    };
  });
}

export function computerPrompt(viewport: Viewport): string {
  return `You are operating a computer. Each turn you are shown a screenshot of the screen and nothing else.

The screenshot is ${viewport.imageWidth} by ${viewport.imageHeight} pixels. Coordinates are measured from the top-left corner: x to the right, y downwards.

Call exactly one of the tools you have been given. Do not describe what you would do — do it.

Rules:
- One tool call per turn, and nothing else.
- You cannot see element names or ids. Read the screenshot.
- A click that lands on nothing is still a turn you have spent.
- To type into a field, click it first, then type. The list has a search box.
- The list scrolls. If what you want is not visible, scroll it or search.
- Do exactly what was asked and nothing more, then call finish. Extra changes count against you.`;
}

/**
 * The one geometry there is.
 *
 * There used to be two: Chromium photographed the viewport at 1180×720 where
 * image pixels and CSS pixels coincide, and an in-page harness photographed the
 * DOM at half scale where they did not. Two geometries meant two chances to
 * convert a coordinate wrongly, and a model that clicked the top-left corner of
 * every screen looked like a weak model rather than a scaling bug.
 *
 * Runs now come from one driver, so there is one number. Anything that needs to
 * place a click on a screenshot reads it from here.
 */
export const SCREEN = {
  width: 1180,
  height: 720,
  imageWidth: 1180,
  imageHeight: 720,
} as const;
