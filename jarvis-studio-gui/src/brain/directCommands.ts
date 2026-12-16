/**
 * Complete one-step commands NEX runs without asking a model: switches, alarms,
 * timers, volume, "call X", "open X" (for apps on practically every phone), and requests
 * made only of such commands ("turn on the torch and set volume to 40").
 *
 * The logic is Rust: `core/src/language/direct_commands.rs`. This module is its typed face.
 */

import { coreCall } from "./core";
import { persianDeviceCommand, persianToEnglishCommand } from "./persianCommands";
import type { Phrasing } from "./learnedPhrasings";
import type { ResultStatus } from "./results";
import type { ToolCall, ToolResult } from "./types";

/** `tv`: a TV is paired, so music and volume steps are left to the model (they may mean
 *  the TV). `learned`: the confirmed phrasings (learnedPhrasings.ts). */
export interface DirectOptions {
  tv?: boolean;
  learned?: Phrasing[];
}

/**
 * The command a request is, read from its words: each kind of command has its own words
 * (a switch: a subject and on/off; a timer: "timer" and a length), and the request is
 * that command when every other word is filler ("please", "the", "can you", "now"). Any
 * other word ("when I get home", "don't", "in 5 minutes") leaves it to the model. Then a
 * learned phrasing, if one is the request's.
 */
export function directCommand(
  text: string,
  { tv = false, learned = [] }: DirectOptions = {},
): ToolCall | undefined {
  const fa = text
    .replace(/[۰-۹]/g, (d) => String("۰۱۲۳۴۵۶۷۸۹".indexOf(d)))
    .replace(/(^|\s)ده(?=\s|$)/g, (_m, space) => space + "10")
    .replace(/(^|\s)هفت(?=\s|$)/g, (_m, space) => space + "7")
    .replace(/‌/g, " ")
    .trim();
  if (/^(?:چقدر شارژ دارم|شارژم چقدره)[؟?]?$/.test(fa))
    return { id: "direct-status", name: "get_device_status", args: {} };
  if (/^(?:شارژ|باتری|وضعیت باتری|دمای باتری)(?: گوشی)?(?: چنده| چند درصده| چقدره)?[؟?]?$/.test(fa))
    return { id: "direct-status", name: "get_device_status", args: {} };
  const timer = fa.match(/^(?:یک |یه )?تایمر (\d+) دقیقه(?: ای)?(?: (?:بذار|بگذار|تنظیم کن))?$/);
  if (timer)
    return { id: "direct-timer", name: "set_timer", args: { seconds: Number(timer[1]) * 60 } };
  const alarm = fa.match(
    /^(?:برای )?فردا(?: ساعت)? (\d{1,2})(?::(\d{2}))?(?: صبح)? (?:بیدارم کن|آلارم (?:بذار|تنظیم کن))$/,
  );
  if (alarm)
    return {
      id: "direct-alarm",
      name: "set_alarm",
      args: { hour: Number(alarm[1]), minute: Number(alarm[2] || 0), day: "tomorrow" },
    };
  const relativeDevice = persianDeviceCommand(text);
  if (relativeDevice) return relativeDevice;
  const direct = coreCall<ToolCall | null>("language.direct_command", text, tv, learned);
  if (direct) return direct;
  // NEX: a Persian request gets one more chance, translated to the English command it
  // means. English (and a learned phrasing, matched above) is untouched.
  const translated = persianToEnglishCommand(text);
  if (translated === text) return undefined;
  return coreCall<ToolCall | null>("language.direct_command", translated, tv, []) ?? undefined;
}

/**
 * The steps of a request made only of direct commands, in order: two to six joined by
 * "and", "then", a comma, a sentence break, "&", "+", "aur"/"phir"… Undefined when any
 * part isn't one, for a lone command (that is `directCommand`'s) and when "call X" isn't
 * the last step. A switch may lean on the part before it ("turn on the torch and do not
 * disturb", "turn the torch on then off"). Options as for `directCommand`.
 */
export function directChain(
  text: string,
  { tv = false, learned = [] }: DirectOptions = {},
): ToolCall[] | undefined {
  const chain = coreCall<ToolCall[] | null>("language.direct_chain", text, tv, learned);
  if (chain) return chain;
  const translated = persianToEnglishCommand(text);
  if (translated === text) return undefined;
  return coreCall<ToolCall[] | null>("language.direct_chain", translated, tv, []) ?? undefined;
}

/** One step of a chain in words ("turn Do Not Disturb on", "set an alarm for 7:30 AM"):
 *  what the step's own journaled run is for. */
export function directStep({ name, args }: ToolCall): string {
  return coreCall("language.direct_step", { name, args });
}

/**
 * The reply to a chain, in its receipts' own words, and its status. `ran`: the results of
 * the steps that ran, in order; `notRun`: the calls STOP kept from running, which the reply
 * names. All succeeded → the receipts as sentences; otherwise each step labelled as the
 * model path labels it ("(unconfirmed)", "(failed)", "(not done)"). The status is
 * "succeeded" only when every step ran and succeeded, otherwise the worst step's.
 */
export function directChainReply(
  ran: ToolResult[],
  notRun: ToolCall[],
): { reply: string; status: ResultStatus } {
  const outcomes = ran.map(({ ok, summary, result }) => ({ ok, summary, status: result?.status }));
  const steps = notRun.map(({ name, args }) => ({ name, args }));
  return coreCall("language.direct_chain_reply", outcomes, steps);
}
