import type { JSX } from '@solidjs/web';
import { Button } from './Button';

export interface FilePickButtonProps {
  readonly label: string;
  readonly icon?: JSX.Element;
  /** File types, as in `<input accept>`. The dialog lets the user get around it, so check the file too. */
  readonly accept: string;
  readonly loading?: boolean;
  readonly onPick: (file: File) => void;
}

/**
 * @primitive FilePickButton
 * @invariants
 * - A secondary `<Button />` that opens the file dialog and hands over one file. Owns the hidden file input, so pages
 *   render none. Picking the same file again counts as a new pick. Knows nothing about what the file is for.
 * @consumers `ProfilesPage` (a profile's own image)
 */
export function FilePickButton(props: FilePickButtonProps): JSX.Element {
  let input: HTMLInputElement | undefined;
  return (
    <>
      <input
        ref={input}
        type="file"
        hidden
        accept={props.accept}
        onChange={(event) => {
          const file = event.currentTarget.files?.[0];
          if (file) props.onPick(file);
          event.currentTarget.value = '';
        }}
      />
      <Button
        variant="secondary"
        leadingIcon={props.icon}
        loading={props.loading}
        onClick={() => input?.click()}
      >
        {props.label}
      </Button>
    </>
  );
}
