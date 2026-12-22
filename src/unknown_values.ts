import { AsyncLocalStorage } from "node:async_hooks";
import { appendDebugLog } from "./logger.js";
import { checkForUpdateNow, howToUpdate, newerBrowserDo, packaging } from "./update_check.js";
import { BROWSERDO_VERSION } from "./version.js";

/**
 * What the browser sent that this BrowserDo does not know, per tool call.
 * values: of a field BrowserDo translates or branches on, so it may have misread the result. One
 *   shown to the model as it is was not misread, and is not counted.
 * fields: outside the pdl this BrowserDo was built against (protocol_fields.ts). Not misread, as
 *   the browser keeps every field it once had, but with the versions matched there are none, so
 *   one has BrowserDo look for a newer self at once.
 */
export interface Unknown {
  values: Set<string>;
  fields: Set<string>;
}

const seen = new AsyncLocalStorage<Unknown>();

export function noneUnknown(): Unknown {
  return { values: new Set(), fields: new Set() };
}

/** Note that `field` came with a value this BrowserDo does not know. */
export function unknownValue(field: string, value: unknown): void {
  seen.getStore()?.values.add(`${field} ${JSON.stringify(value)}`);
}

/** Note reply fields outside the pdl, as paths ("browserNavigate.loadTimeMs"). */
export function unknownFields(paths: string[]): void {
  if (!paths.length) return;
  const found = seen.getStore()?.fields;
  for (const p of paths) found?.add(p);
  void appendDebugLog("unknown_values", "fields not in the pdl", { paths });
  void checkForUpdateNow();
}

/** Run one tool call, collecting what it met. */
export function withUnknownValues<T>(found: Unknown, run: () => T): T {
  return seen.run(found, run);
}

/**
 * What to tell the model, or "". Unknown fields alone say nothing while no newer BrowserDo is
 * known: there is nothing to do, and the check they started tells the later replies.
 */
export function unknownValuesNote(found: Unknown, browserVersion: string | undefined, agent?: string): string {
  const latest = newerBrowserDo();
  if (!found.values.size && !(found.fields.size && latest)) return "";
  const browser = browserVersion ? `Embiody ${browserVersion}` : "The browser";
  const what = [
    ...found.values,
    ...(latest && found.fields.size ? [`the fields ${[...found.fields].join(", ")}`] : []),
  ].join(", ");
  const said = `${browser} sent what BrowserDo ${BROWSERDO_VERSION} does not know: ${what}`;
  const check = found.values.size ? " so part of this result may be misread: check it with a snapshot before going on, and" : "";
  return latest
    ? `${said}. BrowserDo is out of date (${latest} is out),${check} tell the person to update BrowserDo: ${howToUpdate(packaging(), agent)}.`
    : `${said}, so part of this result may be misread: check it with a snapshot before going on.`;
}
