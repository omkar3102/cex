import { LoaderCircle } from "lucide-react";
import styles from "./spinner.module.css";

export function Spinner({ label, size = 16 }: { label?: string; size?: number }) {
  const icon = <LoaderCircle className={styles.icon} size={size} aria-hidden="true"/>;
  if (!label) return icon;
  return <span className={styles.loading} role="status">{icon}{label}</span>;
}
