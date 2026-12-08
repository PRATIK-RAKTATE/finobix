import { useEffect, useRef, useState } from 'react';
import { Text, TextInput, View } from 'react-native';
import { getDocumentAsync } from 'expo-document-picker';
import { File } from 'expo-file-system';
import type { ItrDocumentDto } from '@finobix/contracts';
import type { ApiClient, ImageFile } from '../cloud/api';
import { Button, Card, FieldLabel, ui } from '../components/ui';
import { colors } from '../theme';

export const DOCUMENT_MIME_TYPES = [
  'application/pdf', 'image/*', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.ms-excel', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'text/csv', 'text/tab-separated-values', 'text/plain', 'application/zip', 'application/x-zip-compressed',
];

const STATUS: Record<ItrDocumentDto['status'], string> = {
  uploaded: 'Queued', classifying: 'Identifying document', extracting: 'Reading document', check1: 'Checking totals',
  check2: 'Comparing readings', crosscheck: 'Checking payments', matching: 'Finding invoices',
  ready: 'Ready', needs_review: 'Needs review', error: 'Processing failed',
};
const DONE = new Set(['ready', 'needs_review', 'error']);

function currentFy() {
  const today = new Date(Date.now() + 330 * 60_000);
  const start = today.getUTCFullYear() - Number(today.getUTCMonth() < 3);
  return `${start}-${String((start + 1) % 100).padStart(2, '0')}`;
}

export function removeTemporaryFiles(files: ImageFile[]) {
  for (const item of files) {
    try {
      const file = new File(item.uri);
      if (file.exists) file.delete();
    } catch {
      // Android may already have cleared its cache.
    }
  }
}

export function ItrDocuments({ client, initial }: { client: ApiClient; initial: ImageFile[] }) {
  const [files, setFiles] = useState(initial);
  const tempFiles = useRef(initial);
  const [fy, setFy] = useState(currentFy);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [documents, setDocuments] = useState<ItrDocumentDto[]>([]);
  const [refresh, setRefresh] = useState(0);
  useEffect(() => () => removeTemporaryFiles(tempFiles.current), []);
  useEffect(() => {
    let active = true;
    let next: ReturnType<typeof setTimeout>;
    const load = async () => {
      try {
        const items = await client.itrDocuments();
        if (!active) return;
        setDocuments(items);
        if (items.some(doc => !DONE.has(doc.status))) next = setTimeout(load, 3000);
      } catch (error) {
        if (active) setError(error instanceof Error ? error.message : 'Could not load documents.');
      }
    };
    void load();
    return () => { active = false; clearTimeout(next); };
  }, [client, refresh]);

  const pick = async () => {
    try {
      setError(null);
      const selected = await getDocumentAsync({ multiple: true, type: DOCUMENT_MIME_TYPES, copyToCacheDirectory: true });
      if (selected.canceled) return;
      const selectedFiles = selected.assets.map(asset => ({ uri: asset.uri, name: asset.name, type: asset.mimeType ?? 'application/octet-stream' }));
      removeTemporaryFiles(tempFiles.current);
      tempFiles.current = selectedFiles;
      setFiles(selectedFiles);
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Could not pick documents.');
    }
  };

  const upload = async () => {
    setBusy(true);
    setError(null);
    try {
      const items = await client.uploadItrDocuments(files, fy.trim());
      removeTemporaryFiles(tempFiles.current);
      tempFiles.current = [];
      setFiles([]);
      setDocuments(previous => [...items, ...previous.filter(item => !items.some(uploaded => uploaded.id === item.id))]);
      setRefresh(value => value + 1);
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Could not upload documents.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <Card>
        <FieldLabel>Financial year</FieldLabel>
        <TextInput style={ui.input} value={fy} onChangeText={setFy} editable={!busy}
          keyboardType="numbers-and-punctuation" maxLength={7} placeholder="2026-27" />
        {files.map((file, i) => <Text key={i + file.uri} style={{ color: colors.text, marginVertical: 3 }}>{file.name}</Text>)}
        <View style={[ui.row, { marginTop: 10 }]}>
          <Button label="Choose files" onPress={() => void pick()} disabled={busy} />
          <Button label="Upload" onPress={() => void upload()} busy={busy} disabled={!files.length || !/^20\d{2}-\d{2}$/.test(fy.trim())} />
        </View>
        {error && <Text style={ui.error}>{error}</Text>}
      </Card>
      <Card>
        <FieldLabel>Document status</FieldLabel>
        {documents.length === 0 && <Text style={{ color: colors.subtle }}>No documents uploaded.</Text>}
        {documents.map(doc => (
          <View key={doc.id} style={{ paddingVertical: 8 }}>
            <Text style={{ color: colors.text, fontWeight: '600' }}>{doc.filename}</Text>
            <Text style={{ color: colors.subtle }}>{STATUS[doc.status]} · FY {doc.fy}</Text>
            {doc.error && <Text style={ui.error}>{doc.error}</Text>}
          </View>
        ))}
        <Button label="Refresh" onPress={() => setRefresh(value => value + 1)} />
      </Card>
    </>
  );
}
