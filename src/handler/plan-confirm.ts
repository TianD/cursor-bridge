/** 大任务计划确认：用户回复关键词 */

const CONFIRM_RE =
  /^(确认|开始|执行|ok|yes|go|proceed|继续执行)$/i;

const CANCEL_RE =
  /^(取消|cancel|放弃|no|stop)$/i;

export function isPlanConfirmText(text: string): boolean {
  const t = text.trim();
  if (CONFIRM_RE.test(t)) return true;
  return /^(确认|开始执行)/i.test(t);
}

export function isPlanCancelText(text: string): boolean {
  return CANCEL_RE.test(text.trim());
}
