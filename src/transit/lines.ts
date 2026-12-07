/**
 * Catálogo de líneas tal y como aparece en la página "Líneas" de la web.
 *
 * Esa página solo se sirve a navegadores (la protege un reto JavaScript), así
 * que el bot no la descarga: la lista se mantiene aquí a mano. Las paradas de
 * cada línea sí se consultan en vivo (formulario POST de la propia web).
 * Última revisión: 2026-12-07.
 */
export interface LineInfo {
  id: string;
  name: string;
}

export const LINES: readonly LineInfo[] = [
  { id: '4', name: 'CHANA - ZAIDÍN' },
  { id: '5', name: 'BEETHOVEN - P. NUEVA GRANADA' },
  { id: '7', name: 'FARGUE - PARQUE ALQUERÍAS' },
  { id: '8', name: 'PTS (DILAR) - PALACIO DEPORTES - CNO. ALFACAR' },
  { id: '9', name: 'LOS REBITES - CHANA' },
  { id: '11', name: 'CIRCULAR CNO. RONDA - AYTO. - GRAN VÍA' },
  { id: '13', name: 'CEMENTERIO - P. DE CONGRESOS' },
  { id: '21', name: 'FORUM - P. CIENCIAS - CENTRO - E. AUTOBUSES' },
  { id: '33', name: 'CENES DE LA VEGA - ESTACIÓN AUTOBUSES' },
  { id: '111', name: 'BÚHO CAMINO RONDA - AYTO. - GRAN VÍA' },
  { id: '121', name: 'BÚHO GRAN VÍA - VIOLÓN - CAMINO RONDA' },
  { id: 'C5', name: 'NEPTUNO - CENTRO' },
  { id: 'C30', name: 'ALHAMBRA - CENTRO' },
  { id: 'C31', name: 'ALBAICÍN - CENTRO' },
  { id: 'C32', name: 'ALHAMBRA - ALBAICÍN' },
  { id: 'C34', name: 'SACROMONTE - CENTRO' },
  { id: 'C35', name: 'CEMENTERIO - B. ABOGADO - CENTRO' },
  { id: 'N1', name: 'BOBADILLA - TRIUNFO' },
  { id: 'N3', name: 'CERRILLO MARACENA - TRIUNFO' },
  { id: 'N5', name: 'MODESTO CENDOYA - JOAQUINA EGUARAS - TRIUNFO' },
  { id: 'N6', name: 'CASERÍA DEL CERRO - AVDA. PULIANAS - CALETA' },
  { id: 'N9', name: 'SAN MIGUEL - TRIUNFO' },
  { id: 'S0', name: 'BOLA DE ORO - PT SALUD' },
  { id: 'S2', name: 'VILLA ARGAZ - CENTRO' },
  { id: 'U1', name: 'CAMPUS AYNADAMAR - CAMPUS CARTUJA' },
  { id: 'U2', name: 'CAMPUS FUENTE NUEVA - CARTUJA' },
  { id: 'U3', name: 'PT SALUD - CAMPUS CARTUJA - CNO. ALFACAR' },
];

const BY_ID = new Map(LINES.map((l) => [l.id, l]));

export function findLine(id: string): LineInfo | undefined {
  return BY_ID.get(id);
}

/** Ordena identificadores de línea: numéricas primero, luego alfabético. */
export function compareLines(a: string, b: string): number {
  const na = /^\d+$/.test(a);
  const nb = /^\d+$/.test(b);
  if (na && nb) return Number(a) - Number(b);
  if (na) return -1;
  if (nb) return 1;
  return a.localeCompare(b, 'es', { numeric: true });
}
