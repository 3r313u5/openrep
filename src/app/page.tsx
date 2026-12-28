import { OpenRepApp } from "@/components/OpenRepApp";
import packageInfo from "../../package.json";

export default function Home() {
  return <OpenRepApp version={packageInfo.version} />;
}
