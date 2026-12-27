// Copy buttons: any button with data-copy copies that text and says so for a moment, on screen and
// to a screen reader. data-copy is read on each press, since the install switch changes it.
const said = document.createElement('p');
said.setAttribute('role', 'status');
said.className = 'sr';
document.body.append(said);

document.querySelectorAll<HTMLButtonElement>('button[data-copy]').forEach((button) => {
  const label = button.textContent;
  let timer = 0;
  const say = (words: string) => {
    clearTimeout(timer);
    button.textContent = words;
    said.textContent = words;
    timer = window.setTimeout(() => {
      button.textContent = label;
      said.textContent = '';
      delete button.dataset.done;
    }, 1600);
  };
  button.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(button.dataset.copy ?? '');
      button.dataset.done = '';
      say('Copied');
    } catch {
      say('Not copied'); // the clipboard is blocked: the command is still there to select
    }
  });
});
