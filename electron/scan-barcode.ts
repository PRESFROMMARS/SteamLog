/** Printable US-English HID keys, excluding space so a barcode remains one token. */
export function isWindowsScannerBarcode(value:unknown):value is string {
 return typeof value==='string'&&value.length>0&&value.length<=128&&!/[^!-~]/.test(value);
}
