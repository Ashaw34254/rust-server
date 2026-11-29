import { useState } from 'react';
import { api } from '../api';
import { Button, ErrorBox, TextInput, useAction } from '../ui';

export function LoginPage({ onLoggedIn }: { onLoggedIn: () => void }) {
  const [username, setUsername] = useState(() => localStorage.getItem('rustdeck.lastUser') ?? '');
  const [password, setPassword] = useState('');
  const { busy, error, run } = useAction();

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (await run(() => api.login(username.trim(), password))) {
      localStorage.setItem('rustdeck.lastUser', username.trim());
      onLoggedIn();
    }
  };

  return (
    <div className="grid min-h-screen place-items-center px-4">
      <form onSubmit={submit} className="w-full max-w-sm rounded-2xl border border-neutral-800 bg-neutral-900/70 p-6 sm:p-8">
        <div className="mb-6 flex items-center gap-2 text-lg font-bold">
          <span className="grid h-8 w-8 place-items-center rounded-lg bg-rust-500 text-white">R</span>
          RustDeck
        </div>
        <label className="block text-sm text-neutral-300" htmlFor="user">
          Username
        </label>
        <TextInput
          id="user"
          autoComplete="username"
          autoCapitalize="none"
          autoFocus={!username}
          value={username}
          onChange={(e) => setUsername(e.target.value)}
          className="mt-1"
        />
        <label className="mt-4 block text-sm text-neutral-300" htmlFor="pw">
          Password
        </label>
        <TextInput
          id="pw"
          type="password"
          autoComplete="current-password"
          autoFocus={!!username}
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          className="mt-1"
        />
        <Button variant="primary" type="submit" disabled={busy || !password || !username.trim()} className="mt-5 w-full">
          {busy ? 'Signing in…' : 'Sign in'}
        </Button>
        <ErrorBox message={error} />
      </form>
    </div>
  );
}
