import '@material/web/button/filled-tonal-button.js';
import '@material/web/icon/icon.js';
import '@material/web/iconbutton/icon-button.js';
import '@material/web/slider/slider.js';
import help from '@material-symbols/svg-400/rounded/help.svg?raw';
import map from '@material-symbols/svg-400/rounded/map.svg?raw';
import mobile_rotate from '@material-symbols/svg-400/rounded/mobile_rotate.svg?raw';
import my_location from '@material-symbols/svg-400/rounded/my_location.svg?raw';
import photo_camera from '@material-symbols/svg-400/rounded/photo_camera.svg?raw';
import settings from '@material-symbols/svg-400/rounded/settings.svg?raw';

const ICONS: Record<string, string> = { help, map, mobile_rotate, my_location, photo_camera, settings };
/** Fill every <md-icon data-icon="name"> with its picture, so there is no icon font to download. */
for (const el of document.querySelectorAll<HTMLElement>('md-icon[data-icon]')) el.innerHTML = ICONS[el.dataset.icon!];
