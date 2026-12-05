export interface ExtractedProposal {
  raw: string;
  manifest: unknown;
}

const MARKER = /\[\[CAPABILITY_PROPOSAL\]\]([\s\S]*?)\[\[\/CAPABILITY_PROPOSAL\]\]/gi;
const FENCE = /```(?:capability|capability-proposal|json:capability)\s*([\s\S]*?)```/gi;

/** Extrae propuestas de capacidad que el bot deja en su respuesta. */
export function extractCapabilityProposals(text: string): {
  text: string;
  proposals: ExtractedProposal[];
} {
  const proposals: ExtractedProposal[] = [];
  const clean = text
    .replace(MARKER, (_full, body: string) => {
      const raw = body.trim();
      const manifest = parseJson(raw);
      if (manifest) proposals.push({ raw, manifest });
      return '';
    })
    .replace(FENCE, (_full, body: string) => {
      const raw = body.trim();
      const manifest = parseJson(raw);
      if (manifest) proposals.push({ raw, manifest });
      return '';
    })
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return { text: clean, proposals };
}

function parseJson(raw: string): unknown | null {
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return null;
  }
}
