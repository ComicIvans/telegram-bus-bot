import type { Context, Scenes } from 'telegraf';
import type { Config } from '../config.ts';
import type { Repo } from '../db/repo.ts';
import type { TransitClient } from '../transit/client.ts';
import type { Logger } from '../logger.ts';

export interface BotContext extends Context {
  session: Scenes.WizardSession;
  scene: Scenes.SceneContextScene<BotContext, Scenes.WizardSessionData>;
  wizard: Scenes.WizardContextWizard<BotContext>;
}

export interface BotDeps {
  config: Config;
  repo: Repo;
  transit: TransitClient;
  logger: Logger;
}

export const COMMANDS = [
  { command: 'parada', description: 'Próximos autobuses de una parada' },
  { command: 'buscar', description: 'Buscar paradas por nombre' },
  { command: 'misparadas', description: 'Tus paradas recientes' },
  { command: 'lineas', description: 'Lista de líneas' },
  { command: 'linea', description: 'Paradas de una línea (p. ej. /linea 4)' },
  { command: 'suscribir', description: 'Crear un aviso de llegada' },
  {
    command: 'missuscripciones',
    description: 'Ver, cambiar y borrar tus avisos',
  },
  { command: 'pausar', description: 'Pausar los avisos (hoy o N días)' },
  { command: 'reanudar', description: 'Reanudar los avisos' },
  { command: 'cancelar', description: 'Cancelar la operación en curso' },
  { command: 'help', description: 'Ayuda' },
] as const;
