function getErrorMessage(error) {
  if (typeof error?.message === 'string' && error.message.trim()) return error.message.trim();
  if (typeof error === 'string' && error.trim()) return error.trim();
  return 'チャットでエラーが発生しました。';
}

export function createErrorReporter({ notice, messageElement, closeButton, consoleImpl = console }) {
  function clear() {
    if (!notice || !messageElement) return;
    notice.hidden = true;
    messageElement.textContent = '';
  }

  function report(error, context = 'AIチャット') {
    if (error?.name === 'AbortError') return false;
    const message = getErrorMessage(error);
    consoleImpl.error(`[${context}] ${message}`, error);
    if (notice && messageElement) {
      messageElement.textContent = message;
      notice.hidden = false;
    }
    return true;
  }

  closeButton?.addEventListener('click', clear);
  return Object.freeze({ report, clear });
}
