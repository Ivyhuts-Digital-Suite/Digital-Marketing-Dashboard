import { redirect } from 'next/navigation';

/** The former creative placeholder is now Content Studio (M12). */
export default function Page() {
  redirect('/content-studio');
}
