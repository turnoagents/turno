import { IconLanguage } from "@tabler/icons-react";
import { useTranslation } from "react-i18next";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { isLocale, setLocale } from "@/i18n";

/**
 * The interface language for this browser. The package default comes from the brand config;
 * choosing here saves the person's own preference and switches the app at once.
 */
export function LanguageRow() {
  const { t, i18n } = useTranslation();
  const current = i18n.resolvedLanguage === "pt-BR" ? "pt-BR" : "en";
  return (
    <Item size="sm">
      <ItemMedia variant="icon">
        <IconLanguage />
      </ItemMedia>
      <ItemContent>
        <ItemTitle>{t("Language")}</ItemTitle>
        <ItemDescription>
          {t("Choose the language of the interface.")}
        </ItemDescription>
      </ItemContent>
      <ItemActions>
        <Select
          value={current}
          onValueChange={(value) => {
            if (isLocale(value)) setLocale(value);
          }}
        >
          <SelectTrigger aria-label={t("Language")}>
            <SelectValue>
              {current === "pt-BR" ? t("Portuguese (Brazil)") : t("English")}
            </SelectValue>
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="en">{t("English")}</SelectItem>
            <SelectItem value="pt-BR">{t("Portuguese (Brazil)")}</SelectItem>
          </SelectContent>
        </Select>
      </ItemActions>
    </Item>
  );
}
