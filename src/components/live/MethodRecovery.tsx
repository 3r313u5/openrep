import { Component, createRef } from "react";

export const risk = "Tus últimos cambios solo están en esta pantalla. Si la cierras o recargas, se pierden";
const protectedCopy = "Ahora no se pueden guardar cambios nuevos. Lo que ya habías anotado sigue en este dispositivo";
export const restored = "Ya se pueden guardar cambios. Tu sesión está en este dispositivo";

type Props = {
  paused: boolean;
  verified: boolean;
  failed: boolean;
  dirty: boolean;
  checking: boolean;
  stillPaused: number;
  resumedPause: boolean;
  recovered: boolean;
  recover: () => void;
  onRecovered: () => void;
  returnFocus: () => void;
};

/** El foco se comprueba antes de que React quite el botón. Después ya apuntaría a BODY. */
export class MethodRecovery extends Component<Props> {
  private button = createRef<HTMLButtonElement>();
  private paused = this.props.paused || this.props.resumedPause;

  getSnapshotBeforeUpdate() {
    return document.hasFocus() && document.activeElement === this.button.current;
  }

  componentDidUpdate(_previous: Props, _state: unknown, focused: boolean) {
    const { paused, checking, verified, dirty, returnFocus, onRecovered } = this.props;
    if (paused) this.paused = true;
    if (paused || checking || !verified || dirty) return;
    if (focused) returnFocus();
    if (this.paused) {
      this.paused = false;
      onRecovered();
    }
  }

  render() {
    const { paused, failed, dirty, verified, checking, stillPaused, recover } = this.props;
    const show = paused || dirty || checking;
    const warning = failed ? "No se ha podido guardar en este navegador. " + risk :
      dirty ? risk : verified ? protectedCopy :
        "No hemos podido comprobar la copia. Si cierras o recargas, puedes perder los últimos cambios.";
    return (
      <div className="ms-recovery" data-visible={show || this.props.recovered}>
        <div role="status" aria-atomic="false">
          <p className={show && (dirty || !verified) ? "ms-error" : undefined}>
            {show ? warning : this.props.recovered ? restored : ""}
          </p>
          {paused && stillPaused > 0 && <p key={stillPaused}>Todavía no se pueden guardar cambios</p>}
        </div>
        {show && <button type="button" ref={this.button} data-intent="recover" aria-disabled={checking}
          onClick={recover}>{paused ? "Comprobar de nuevo" : "Reintentar guardado"}</button>}
      </div>
    );
  }
}
