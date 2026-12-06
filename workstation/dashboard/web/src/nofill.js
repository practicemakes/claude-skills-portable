// Spread onto every free-text field so no password manager offers to fill it.
// Each honours only its own marker: autocomplete="off" stops the browsers but
// not 1Password, which reads a bare "name" box as a login field. Keep field
// names off name/email/username too. iOS Safari honours none of these markers
// and offers the contact card from the words alone, placeholders included:
// "first prompt" read as a first name, "name (optional)" as a full name.
// With no label it takes the text before the field as one, so a free-text box
// under a transcript gets an explicit <label> (sr-only) to read instead.
// Spread it on a <form> and its selects as well: a manager classifies the
// whole form, and an unmarked one with a submit reads as a contact form.

export const noFill = {
  autoComplete: 'off',
  'data-1p-ignore': '',
  'data-lpignore': 'true',
  'data-bwignore': '',
  'data-form-type': 'other',
  'data-protonpass-ignore': '',
};
