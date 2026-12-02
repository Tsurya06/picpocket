/**
 * Android's folder picker hands back a "tree" uri:
 *
 *   content://com.android.externalstorage.documents/tree/primary%3ADCIM%2FCamera
 *
 * Everything inside it keeps that tree in front of the entry:
 *
 *   content://…/tree/primary%3ADCIM%2FCamera/document/primary%3ADCIM%2FCamera%2FIMG_1.jpg
 *
 * expo-file-system asks Android about such an entry through `fromTreeUri`, which
 * only reads the tree part and answers for the tree root — so a photo looks like
 * the picked folder itself and every entry looks like a folder. Asking about the
 * single-document form below gives the real entry, and the tree form of a
 * subfolder is what lets us list that subfolder's children.
 *
 * Plain `file://` paths (iOS, cache copies) have no such parts and are used as-is.
 */

const SCHEME = 'content://';
const TREE_SEGMENT = '/tree/';
const DOCUMENT_SEGMENT = '/document/';

interface ContentUriParts {
  /** `content://authority` */
  readonly origin: string;
  /** The encoded document id, e.g. `primary%3ADCIM%2FCamera%2FIMG_1.jpg`. */
  readonly documentId: string;
}

const splitContentUri = (uri: string): ContentUriParts | null => {
  if (!uri.startsWith(SCHEME)) return null;
  const trimmed = uri.replace(/\/+$/, '');
  const documentIndex = trimmed.lastIndexOf(DOCUMENT_SEGMENT);
  if (documentIndex < SCHEME.length) return null;
  const treeIndex = trimmed.indexOf(TREE_SEGMENT, SCHEME.length);
  if (treeIndex < 0 || treeIndex > documentIndex) return null;
  const documentId = trimmed.slice(documentIndex + DOCUMENT_SEGMENT.length);
  if (documentId.length === 0) return null;
  return { origin: trimmed.slice(0, treeIndex), documentId };
};

/** Some providers list children without the tree in front: `content://…/document/<id>`. */
const splitDocumentUri = (uri: string): ContentUriParts | null => {
  if (!uri.startsWith(SCHEME)) return null;
  const trimmed = uri.replace(/\/+$/, '');
  const documentIndex = trimmed.lastIndexOf(DOCUMENT_SEGMENT);
  if (documentIndex < SCHEME.length || trimmed.indexOf(TREE_SEGMENT, SCHEME.length) >= 0) return null;
  const documentId = trimmed.slice(documentIndex + DOCUMENT_SEGMENT.length);
  if (documentId.length === 0) return null;
  return { origin: trimmed.slice(0, documentIndex), documentId };
};

/** `content://…/document/<id>` — one real file or folder, no tree in front. */
export const documentUriOf = (uri: string): string | null => {
  const parts = splitContentUri(uri) ?? splitDocumentUri(uri);
  return parts === null ? null : `${parts.origin}/document/${parts.documentId}`;
};

/** `content://…/tree/<id>` — a folder address whose children `list()` can read. */
export const folderTreeUriOf = (uri: string): string | null => {
  const parts = splitContentUri(uri) ?? splitDocumentUri(uri);
  return parts === null ? null : `${parts.origin}/tree/${parts.documentId}`;
};

const decode = (value: string): string => {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
};

/**
 * Real display name of a SAF entry. The uri only carries the encoded document
 * id (`primary%3ADCIM%2FCamera%2FIMG_1.jpg`), which would otherwise be uploaded
 * as the file name and shown in the card.
 */
export const fileNameOf = (uri: string): string | null => {
  const parts = splitContentUri(uri);
  const source = parts === null ? uri.replace(/\/+$/, '') : parts.documentId;
  const decoded = decode(source);
  // A folder uri ends in its document id: `tree/primary%3ADCIM` → `primary:DCIM`.
  const leaf = decoded.slice(decoded.lastIndexOf('/') + 1).split(':').pop() ?? '';
  return leaf.length > 0 ? leaf : null;
};
