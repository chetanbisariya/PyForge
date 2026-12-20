/**
 * Minimal extension system (design + working in-process registry).
 *
 * An extension is a manifest plus an activate() that receives a scoped API:
 * it can register commands (which appear in the command palette) and read
 * basic workspace state. Extensions run in-process in v0.1; sandboxing and
 * loading third-party extensions from disk are roadmap items
 * (docs/EXTENSIONS.md).
 */
export interface ExtensionManifest {
  id: string;
  name: string;
  version: string;
  description: string;
}

export interface RegisteredCommand {
  id: string;
  title: string;
  run: () => void | Promise<void>;
}

export interface ExtensionApi {
  registerCommand(command: RegisteredCommand): void;
}

export interface Extension {
  manifest: ExtensionManifest;
  activate(api: ExtensionApi): void;
}

const commands = new Map<string, RegisteredCommand>();
const manifests: ExtensionManifest[] = [];

export function activateExtension(ext: Extension): void {
  manifests.push(ext.manifest);
  ext.activate({
    registerCommand(command) {
      commands.set(command.id, command);
    },
  });
}

export function extensionCommands(): RegisteredCommand[] {
  return [...commands.values()];
}

export function installedExtensions(): ExtensionManifest[] {
  return [...manifests];
}
