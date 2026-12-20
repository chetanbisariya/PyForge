"""Hello from PyForge — open this folder in the IDE and press Run."""

from greeter import greet


def main() -> None:
    for name in ["world", "Python", "PyForge"]:
        print(greet(name))


if __name__ == "__main__":
    main()
