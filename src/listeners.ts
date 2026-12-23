// Tell every listener of the game: one that throws stops neither the others nor the connection, its error shows like any other of the page
export function tell<Args extends unknown[]>(listeners: Iterable<(...args: Args) => void>, ...args: Args): void {
  for (const listener of listeners) {
    try {
      listener(...args);
    } catch (error) {
      if ("document" in globalThis && typeof reportError === "function") {
        reportError(error);
      } else {
        console.error(error);
      }
    }
  }
}

// Read a message of the server: one that can't be read is dropped and the connection goes on with the next, it never ends the process of Node
export function readMessage(read: () => void): void {
  try {
    read();
  } catch {
    // Not a message of this protocol
  }
}
