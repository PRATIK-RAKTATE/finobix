import { Directory, File, Paths } from 'expo-file-system';
import { getInfoAsync, downloadAsync } from 'expo-file-system/legacy';

const receipts = () => new Directory(Paths.cache, 'finobix-receipts');

export function clearReceiptCache() {
  const dir = receipts();
  if (dir.exists) dir.delete();
}

export async function downloadReceipt(url: string, token: string, filename: string) {
  const dir = receipts();
  dir.create({ intermediates: true, idempotent: true });
  const file = new File(dir, filename);
  try {
    const result = await downloadAsync(url, file.uri, { headers: { Authorization: `Bearer ${token}` } });
    if (result.status !== 200 && (await getInfoAsync(file.uri)).exists) file.delete();
    return result;
  } catch (error) {
    if (file.exists) file.delete();
    throw error;
  }
}
