const groupedNumber = /^-?(?:(?:\d+|\d{1,3}(?:\.\d{3})+)(?:,\d*)?|,\d*)$/;
const decimalNumber = /^-?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i;

function groupDigits(value: string): string {
  const [whole, fraction] = value.split(',');
  const grouped = whole.replace(/^(-?)0+(?=\d)/, '$1').replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  return fraction === undefined ? grouped : `${grouped},${fraction}`;
}

export function wireNumericInputs(container: HTMLElement): void {
  for (const field of container.querySelectorAll<HTMLInputElement>('input[data-number]')) {
    const decimal = field.dataset.number === 'decimal';
    const initial = decimal ? field.value.replace('.', ',') : field.value;
    if (groupedNumber.test(initial)) field.value = groupDigits(initial);

    field.addEventListener('input', (event) => {
      if (!(event instanceof InputEvent) || event.isComposing) return;
      const value = field.value;
      let caret = field.selectionStart ?? value.length;
      const editing = event.inputType?.startsWith('delete') || (event.inputType === 'insertText' && event.data?.length === 1);
      let localized = value;
      if (editing) {
        // A newly typed dot can mark a decimal. Existing dots are display separators.
        if (decimal && event.data === '.' && !value.includes(',')) {
          localized = value.slice(0, caret - 1) + ',' + value.slice(caret);
        }
      } else if (decimal && !groupedNumber.test(value) && decimalNumber.test(value)) {
        localized = value.replace('.', ',');
      }
      const plain = localized.replaceAll('.', '');
      if ((!editing && !groupedNumber.test(localized)) || !groupedNumber.test(plain) || (!decimal && plain.includes(','))) return;

      const formatted = groupDigits(plain);
      if (formatted === value) return;
      const prefix = localized.slice(0, caret).replaceAll('.', '');
      const removed = plain.length - formatted.replaceAll('.', '').length;
      let chars = Math.max(0, prefix.length - removed);
      caret = 0;
      while (chars > 0 && caret < formatted.length) {
        if (formatted[caret] !== '.') chars--;
        caret++;
      }
      if (event.inputType === 'deleteContentForward' && formatted[caret] === '.') caret++;
      field.value = formatted;
      field.setSelectionRange(caret, caret);
    });
  }
}

function invalidNumber(field: HTMLInputElement, message: string): never {
  field.focus();
  const label = field.labels?.[0]?.textContent ?? 'Kolom angka';
  throw new Error(`${label}. ${message}`);
}

export function readDecimal(field: HTMLInputElement): string {
  const value = field.value.trim();
  const normalized = groupedNumber.test(value) ? value.replaceAll('.', '').replace(',', '.') : value;
  if (!decimalNumber.test(normalized) || normalized.startsWith('-')) {
    invalidNumber(field, 'Masukkan angka nol atau lebih. Gunakan koma untuk desimal.');
  }
  return normalized;
}

export function readNumber(field: HTMLInputElement, min = 0): number {
  const decimal = field.dataset.number === 'decimal';
  if (decimal) {
    const amount = Number(readDecimal(field));
    if (Number.isFinite(amount) && amount >= min) return amount;
  } else {
    const value = field.value.trim();
    if (value && !/^(?:\d+|\d{1,3}(?:\.\d{3})+)$/.test(value)) {
      invalidNumber(field, 'Masukkan nominal rupiah bulat.');
    }
    const amount = Number(value.replaceAll('.', ''));
    if (!Number.isSafeInteger(amount)) invalidNumber(field, 'Nominal melebihi batas yang dapat disimpan.');
    if (amount >= min) return amount;
  }
  invalidNumber(field, min > 0 ? 'Masukkan rupiah bulat lebih dari 0.' : 'Masukkan angka yang valid.');
}
