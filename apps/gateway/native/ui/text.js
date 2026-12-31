import { en } from './en.js';

/** macOS 的语言：中文系统显示中文，其他都显示英文，与桌面一致（D-29）。 */
const system = !/^zh\b/iu.test(navigator.language);
export let english = system;

/** 中文原文就是键，`${}` 在键里写成 {0}、{1}。宿主和服务回来的话也用它换；没有英文的照原样显示。 */
export function t(text, ...values) {
  const key = typeof text === 'string' ? text : text.reduce((all, part, index) => `${all}{${index - 1}}${part}`);
  return ((english && en[key]) || key).replace(/\{(\d)\}/gu, (_, index) => values[index]);
}

/** 页面里写死的文字，连同怎么写回去；第一次换之前收集，那时都还是中文原文。 */
let written;
function collect() {
  written = [];
  const nodes = document.createTreeWalker(document.body, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
  while (nodes.nextNode()) {
    const node = nodes.currentNode;
    if (node.nodeType === Node.TEXT_NODE) {
      const { data } = node;
      if (data.trim())
        written.push(() => (node.data = data.replace(/\S(?:.*\S)?/su, text => t(text.replace(/\s+/gu, ' ')))));
    } else
      for (const name of ['aria-label', 'placeholder']) {
        const text = node.getAttribute(name);
        if (text) written.push(() => node.setAttribute(name, t(text)));
      }
  }
}

/** `language` 是 `system`、`zh` 或 `en`。只换写死的文字；脚本写的由各页在下一次状态更新时重写。 */
export function setLanguage(language) {
  if (!written) collect();
  english = language === 'system' ? system : language === 'en';
  document.documentElement.lang = english ? 'en' : 'zh-CN';
  for (const write of written) write();
}
