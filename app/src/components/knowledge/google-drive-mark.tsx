import { BrandMark } from "@/components/marks/brand-mark";

export function GoogleDriveMark({ className }: { className?: string }) {
  return (
    <BrandMark
      id="google-drive"
      name="Google Drive"
      className={className ? `size-4 ${className}` : "size-4"}
    />
  );
}
