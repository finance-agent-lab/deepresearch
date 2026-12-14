import { Widget, WidgetInput, WidgetOutput } from '../types';

class WidgetExecutor {
  static widgets = new Map<string, Widget>();

  static register(widget: Widget) {
    this.widgets.set(widget.type, widget);
  }

  static getWidget(type: string): Widget | undefined {
    return this.widgets.get(type);
  }

  static async executeAll(input: WidgetInput): Promise<WidgetOutput[]> {
    const selected = Array.from(this.widgets.values()).filter((widget) =>
      widget.shouldExecute(input.classification),
    );
    const results = await Promise.all(
      selected.map((widget) => widget.execute(input)),
    );
    return results.filter((result): result is WidgetOutput => !!result);
  }
}

export default WidgetExecutor;
