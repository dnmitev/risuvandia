export interface Drawing { id: string; updated: number; blob: Blob }

const database = new Promise<IDBDatabase>((resolve, reject) => {
  const request = indexedDB.open('risuvandia', 1);
  request.onupgradeneeded = () => request.result.createObjectStore('drawings', { keyPath: 'id' });
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error);
});
database.catch(() => {}); // every caller below still sees the failure

async function run<T>(mode: IDBTransactionMode, action: (store: IDBObjectStore) => IDBRequest<T>) {
  const transaction = (await database).transaction('drawings', mode);
  const request = action(transaction.objectStore('drawings'));
  transaction.commit(); // does not wait for a page that is just being closed
  return new Promise<T>((resolve, reject) => {
    transaction.oncomplete = () => resolve(request.result);
    transaction.onabort = () => reject(transaction.error);
  });
}

export const put = (drawing: Drawing) => run('readwrite', (store) => store.put(drawing));
export const remove = (id: string) => run('readwrite', (store) => store.delete(id));
/** Newest first. */
export const list = async () =>
  (await run<Drawing[]>('readonly', (store) => store.getAll())).sort((a, b) => b.updated - a.updated);
