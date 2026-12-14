import { useTranslation } from "react-i18next";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { monthLabel } from "@/lib/usage/model";

/**
 * The months that have usage, newest first. A month with none is not offered. The app's own select
 * (32 high, as the controls of the page bar), not the browser's.
 */
export function MonthSelect({
  month,
  months,
  onChange,
}: {
  month: string;
  months: string[];
  onChange: (month: string) => void;
}) {
  const { t, i18n } = useTranslation();
  const options = months.includes(month) ? months : [month, ...months];
  return (
    <Select
      onValueChange={(value) => {
        if (typeof value === "string") onChange(value);
      }}
      value={month}
    >
      <SelectTrigger aria-label={t("Month")} className="min-w-40">
        <SelectValue>{monthLabel(month, i18n.language)}</SelectValue>
      </SelectTrigger>
      <SelectContent>
        {options.map((value) => (
          <SelectItem key={value} value={value}>
            {monthLabel(value, i18n.language)}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
