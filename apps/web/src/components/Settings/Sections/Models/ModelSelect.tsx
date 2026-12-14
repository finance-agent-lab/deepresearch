import Select from '@/components/ui/Select';
import type { MinimalProvider, ModelWithProvider } from '@/lib/models/types';

export function modelOptions(providers: MinimalProvider[]) {
  return providers.flatMap((provider) =>
    provider.chatModels.map((model) => ({
      value: provider.id + '/' + model.key,
      label:
        provider.name +
        ' · ' +
        model.key +
        (model.name === model.key ? '' : ' (' + model.name + ')'),
    })),
  );
}

export default function ModelSelect({
  providers,
  value,
  onChange,
}: {
  providers: MinimalProvider[];
  value?: ModelWithProvider;
  onChange?: (model: ModelWithProvider) => void;
}) {
  const options = modelOptions(providers);
  const existing = value?.providerId + '/' + value?.key;
  const valid = options.some((item) => item.value === existing);
  const selected = valid ? existing : value ? '' : options[0]?.value;
  const label = '聊天与研究模型';
  return (
    <section className="space-y-2">
      <h4 className="text-sm text-black dark:text-white">{label}</h4>
      <Select
        aria-label={label}
        name="chat"
        required
        options={
          selected
            ? options
            : [
                { label: '请重新选择模型', value: '', disabled: true },
                ...options,
              ]
        }
        {...(onChange
          ? {
              value: selected,
              onChange: (event: React.ChangeEvent<HTMLSelectElement>) => {
                const [providerId, key] = event.target.value.split('/');
                onChange({ providerId, key });
              },
            }
          : { defaultValue: selected })}
      />
    </section>
  );
}
