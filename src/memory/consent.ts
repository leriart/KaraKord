/**
 * Reglas puras de consentimiento de memoria compartidas por texto y voz.
 *
 * La detección de una revocación debe ser idéntica en todos los canales: si
 * alguien dice «no me guardes» hablando, la voz no puede seguir guardando lo
 * que el texto ya dejaría de guardar.
 */

/**
 * Petición explícita de dejar de recordar. Solo cuenta cuando habla de los
 * datos de la persona: «olvídalo» o «olvida eso» son charla, no una orden de
 * borrado. Se comprueba antes de escribir cualquier cosa en SQLite.
 */
export function memoryRevocationRequested(text: string): boolean {
  if (!text) return false;
  const t = text.replace(/\s+/g, ' ').trim();
  if (!t) return false;
  // «no me recuerdes / no me guardes» habla directamente de la persona.
  if (/\bno\s+me\s+(?:guardes|recuerdes|memorices)\b/iu.test(t)) return true;
  // Sin el «me» hace falta un objeto explícito sobre sus datos.
  if (
    /\bno\s+(?:guardes|recuerdes|memorices)\b[^.?!\n]{0,40}\b(?:nada\s+de\s+m[ií]|mis\s+datos|nada\s+sobre\s+m[ií]|nada\s+m[ií]o|lo\s+que\s+(?:sabes|tienes|has\s+guardado)\s+de\s+m[ií])(?![\p{L}\p{N}_])/iu.test(
      t,
    )
  ) {
    return true;
  }
  if (
    /\bno\s+(?:quiero|hace\s+falta)\s+que\s+(?:me\s+)?(?:guardes|recuerdes|memorices)\b/iu.test(
      t,
    )
  ) {
    return true;
  }
  if (
    /\bolv[ií]da(?:te)?\s+(?:de\s+m[ií]|mis\s+datos|mis\s+recuerdos|(?:todo\s+)?lo\s+que\s+(?:sabes|tienes|recuerdas|has\s+guardado)\s+de\s+m[ií])(?![\p{L}\p{N}_])/iu.test(
      t,
    )
  ) {
    return true;
  }
  if (/\bolv[ií]dame\b/iu.test(t)) return true;
  if (
    /\bborra\s+(?:mis\s+datos|mis\s+recuerdos|todo\s+lo\s+que\s+(?:sabes|tienes)\s+de\s+m[ií])(?![\p{L}\p{N}_])/iu.test(
      t,
    )
  ) {
    return true;
  }
  return /\b(?:forget|delete)\s+(?:everything|all|my\s+data)\b/i.test(t);
}
