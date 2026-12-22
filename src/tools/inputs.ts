import * as z from 'zod/v4';
import { QUALITIES, type Quality } from '../parse/stream.js';
import { parseLanguage, type Wanted } from '../preferences.js';

export const TypeInput = z.enum(['movie', 'series']).optional().describe('Leave out when unsure');
export const YearInput = z.number().int().min(1870).max(2100).optional().describe('Release year, to tell remakes apart');
export const TitleInput = z.string().trim().min(1).max(200).optional().describe('Title, in any language. If the match looks wrong, retry with the original title or an IMDb id');
export const ImdbInput = z.string().regex(/^tt\d+$/).optional().describe('IMDb id such as tt1160419. Takes priority over title');

export const WANTED_INPUTS = {
  language: z.string().optional().describe('Wanted audio language: "fr", "French", "VFF", "VFQ", "pt-BR"…'),
  subtitles: z.string().optional().describe('Wanted subtitle language. For VOSTFR, pass "fr" here and leave language out. With both, either one is accepted'),
  min_quality: z.enum(QUALITIES).optional(),
  max_size_gb: z.number().positive().optional(),
};

export const AddonInput = z.string().optional().describe('Ask only the addons whose name contains this text');

export function readWanted(input: { language?: string | undefined; subtitles?: string | undefined; min_quality?: Quality | undefined; max_size_gb?: number | undefined }): Wanted {
  return {
    languages: input.language ? [parseLanguage(input.language)] : [],
    subtitles: input.subtitles ? [parseLanguage(input.subtitles)] : [],
    minQuality: input.min_quality ?? null,
    maxSizeGB: input.max_size_gb ?? null,
  };
}
