import { registerHooks } from 'node:module';

registerHooks({
  resolve(specifier, context, nextResolve) {
    try {
      return nextResolve(specifier, context);
    } catch (err) {
      if (context.parentURL?.startsWith('file:')) {
        if (specifier.endsWith('.js')) {
          try {
            return nextResolve(`${specifier.slice(0, -3)}.ts`, context);
          } catch {
            // fall through to original error
          }
        } else if (specifier.startsWith('.')) {
          for (const ext of ['.ts', '.tsx']) {
            try {
              return nextResolve(`${specifier}${ext}`, context);
            } catch {
              // try next extension
            }
          }
        }
      }
      throw err;
    }
  },
});
