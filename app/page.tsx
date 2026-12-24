import HomeView from '../components/home';

// The first screen is the product: a recorded denied call, then the model-free bench. Everything interactive is in
// HomeView (a client component): the gate runs in the visitor's browser, there is no server and no API route.
export default function Home() {
  return <HomeView />;
}
