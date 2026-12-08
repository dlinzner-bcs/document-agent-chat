const form = document.querySelector('#login-form');
const password = document.querySelector('#password');
const error = document.querySelector('#login-error');
const submit = form.querySelector('button');

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  error.hidden = true;
  submit.disabled = true;
  try {
    const response = await fetch('/api/access/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ password: password.value }),
    });
    if (!response.ok) {
      const body = await response.json().catch(() => ({}));
      throw new Error(body.error || 'Sign-in failed.');
    }
    window.location.assign('/');
  } catch (problem) {
    error.textContent = problem.message;
    error.hidden = false;
    password.select();
  } finally {
    submit.disabled = false;
  }
});
