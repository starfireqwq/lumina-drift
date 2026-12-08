import type { ShortcutItem } from '../engine/ShortcutManager';
import type { Translations } from '../locales';

export function localizeShortcut(item: ShortcutItem, t: Translations): { label: string; hint: string } {
  if (Object.prototype.hasOwnProperty.call(t.shortcutActions, item.id)) {
    const { name, desc } = t.shortcutActions[item.id];
    return { label: name, hint: desc };
  }
  return { label: item.name.split(/\s*[（(]/)[0], hint: item.description };
}
