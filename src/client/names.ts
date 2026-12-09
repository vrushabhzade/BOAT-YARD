import {
  checkName,
  normalizeName,
  type NameRejection,
} from '../shared/rules/nameFilter';
import type { RaftDesign } from '../shared/sim/types';

// Boat_Name field logic for the Build screen (Req 16.1, 16.5). The Client
// runs the shared Name_Filter as the player types, so a name the Server would
// reject never reaches it. A rejected name only produces a message: the
// design keeps its last accepted name and nothing else changes.

/** One short reason per Name_Filter rejection. */
export const NAME_REJECTION_TEXT: Readonly<Record<NameRejection, string>> =
  Object.freeze({
    empty: 'Type at least one letter or number.',
    too_long: 'Names can be up to 24 characters.',
    bad_chars: "Use letters, numbers, spaces and ' - ! ? . , only.",
    link: "Names can't contain links.",
    mention: "Names can't mention users or subreddits.",
    blocked: "That name isn't allowed.",
  });

/** The message shown for a rejected name. */
export function nameRejectionMessage(reason: NameRejection): string {
  return `Please pick a different name. ${NAME_REJECTION_TEXT[reason]}`;
}

/** Shown under the field while it is empty (Req 16.6). */
export const DEFAULT_NAME_NOTE = "Leave it empty and we'll pick a name for you.";

export type NameField =
  | { kind: 'empty' }
  | { kind: 'ok'; name: string }
  | { kind: 'rejected'; reason: NameRejection; message: string };

/** Classifies the text in the name field. Blank text means "no name". */
export function checkNameField(text: string): NameField {
  if (normalizeName(text) === '') return { kind: 'empty' };
  const checked = checkName(text);
  if (checked.ok) return { kind: 'ok', name: checked.name };
  return {
    kind: 'rejected',
    reason: checked.reason,
    message: nameRejectionMessage(checked.reason),
  };
}

/** The design with `name` set, or without a name when `name` is undefined. */
export function withName(design: RaftDesign, name: string | undefined): RaftDesign {
  if (design.name === name) return design;
  const { name: _old, ...rest } = design;
  return name === undefined ? rest : { ...rest, name };
}

/**
 * A restored design keeps its name only when the Name_Filter still accepts
 * it (the stored copy may be stale or edited); the name is normalised.
 */
export function restorableName(design: RaftDesign): RaftDesign {
  if (design.name === undefined) return design;
  const field = checkNameField(design.name);
  return withName(design, field.kind === 'ok' ? field.name : undefined);
}
