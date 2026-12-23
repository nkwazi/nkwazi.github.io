import type { ToolModule } from '../core/types';
import { finance } from './finance';

/** Every tool on the site. The order here is the order in the menu. */
export const modules: ToolModule[] = [finance];
