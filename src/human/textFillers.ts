/**
 * Muletillas de espera para texto: una o tres sílabas, nunca una frase hecha.
 * Solo salen cuando el turno tarda de verdad en procesarse.
 */
export const TEXT_FILLERS = [
  'Mmm…',
  'O...k...',
  'Eh…',
  'A ver…',
  'Pues…',
  'Ya…',
  'Mmm, ya…',
  'Este…',
  'Ah…',
  'Ya casi…',
  'Ehm…',
] as const;

export function pickTextFiller(rng: () => number = Math.random): string {
  return TEXT_FILLERS[Math.floor(rng() * TEXT_FILLERS.length)] ?? TEXT_FILLERS[0];
}
